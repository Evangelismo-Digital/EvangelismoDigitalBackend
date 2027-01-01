import { Job, UnrecoverableError, Worker } from 'bullmq'
import { env } from '@config/env/index'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { WORKER_LOGS } from '@common/messages/constants/logs/worker'
import { WORKER_CONSTANTS } from '@common/messages/constants/workers/workers'
import { describeError } from '@common/utils/describe-error'
import { isErr, type Result } from '@common/utils/result'
import type { AppError } from '@common/errors/app-error'
import { logger } from '@infra/logger'
import { JobAlreadyProcessingError } from '@infra/mail/errors/job-already-processing-error'
import type { IEmailSuppressionRepository } from '@infra/mail/repositories/email-suppression-repository.interface'
import type { IMailChannelControlRepository } from '@infra/mail/repositories/mail-channel-control-repository.interface'
import { PrismaEmailSuppressionRepository } from '@infra/mail/repositories/prisma-email-suppression.repository'
import { PrismaMailChannelControlRepository } from '@infra/mail/repositories/prisma-mail-channel-control.repository'
import { collectMetricsEmailsPermanentRejections, collectMetricsEmailsSkipped } from '@infra/metrics/email-metrics'
import { collectMetricsOutboxEventsExpired } from '@infra/metrics/outbox-metrics'
import type { IOutboxDispatchData } from '@infra/outbox/interfaces/outbox-dispatch-data.interface'
import { endCycle, failForGood } from '@infra/outbox/jobs/outbox-settlement'
import { OUTBOX_ERROR_CODES } from '@infra/outbox/policies/outbox-retry-policy'
import { IOutboxEventStatus, type IOutboxRepository } from '@infra/outbox/repositories/outbox-repository.interface'
import { createWorkerConnection } from '@infra/redis/clients/clients'
import { logWorkerErrors } from '@infra/redis/connections/log-worker-errors'
import { attachRedisLogger } from '@infra/redis/connections/redis-bullMQ-connection'
import { captureError } from '@infra/sentry/capture'
import { attemptSend } from './attempt-send'
import { type SendGuard, sendGuardFor } from './send-guard'
import type { SendOutcome } from './send-outcome'

type MailJob = Job<IOutboxDispatchData>

export interface MailWorkerDeps {
  readonly outboxRepository: IOutboxRepository
  readonly channelControl: IMailChannelControlRepository
  readonly suppressions: IEmailSuppressionRepository
}

function unwrap<T>(result: Result<T, AppError>): T {
  if (isErr(result)) throw result.error
  return result.value
}

/**
 * Sends the one e-mail of an event and settles the event in Postgres.
 *
 * A job only throws when the same job should run again (BullMQ retries it up to
 * JOB_ATTEMPTS times); every decided outcome is written to the event and ends the job.
 */
export function createMailJobProcessor(deps: MailWorkerDeps) {
  return async ({ data }: Pick<MailJob, 'data'>): Promise<void> => {
    if (!(await isStillOurs(data, deps.outboxRepository))) {
      countSkipped('stale')
      logger.warn({ publicId: data.publicId }, WORKER_LOGS.STALE_JOB_SKIPPED)
      return
    }
    if (data.expiresAt && new Date(data.expiresAt).getTime() <= Date.now()) {
      await dropLateEmail(data, deps, 'too_late')
      return
    }
    await deliver(data, deps)
  }
}

/** A job can outlive its claim (Redis slow or back from an outage): only the current one may send. */
async function isStillOurs(data: IOutboxDispatchData, repository: IOutboxRepository): Promise<boolean> {
  const event = unwrap(await repository.findByPublicId(data.publicId))
  return event?.status === IOutboxEventStatus.SENDING && event.dispatchVersion === data.dispatchVersion
}

async function deliver(data: IOutboxDispatchData, deps: MailWorkerDeps): Promise<void> {
  const guard = sendGuardFor(data.publicId)
  const turn = await guard.begin()

  if (turn === 'busy') {
    countSkipped('processing')
    throw new JobAlreadyProcessingError()
  }
  if (turn === 'sent') {
    // It went out, but the event was not erased in time.
    countSkipped('already_sent')
    logger.warn({ publicId: data.publicId }, WORKER_LOGS.ALREADY_SENT)
    await eraseEvent(data, deps)
    return
  }
  await settle(await sendAndCloseTurn(data, deps, guard), data, deps)
}

async function sendAndCloseTurn(
  data: IOutboxDispatchData,
  deps: MailWorkerDeps,
  guard: SendGuard,
): Promise<SendOutcome> {
  let outcome: SendOutcome
  try {
    outcome = await attemptSend(data, deps, guard)
  } catch (error) {
    await guard.release()
    throw error
  }
  await (outcome.kind === 'sent' ? guard.sent() : guard.release())
  return outcome
}

function countSkipped(reason: 'stale' | 'processing' | 'already_sent' | 'suppressed'): void {
  collectMetricsEmailsSkipped?.inc({ reason })
}

async function settle(outcome: SendOutcome, data: IOutboxDispatchData, deps: MailWorkerDeps): Promise<void> {
  switch (outcome.kind) {
    case 'sent':
      return eraseEvent(data, deps)
    case 'suppressed':
      countSkipped('suppressed')
      logger.info({ publicId: data.publicId }, WORKER_LOGS.SUPPRESSED_SKIPPED)
      return eraseEvent(data, deps)
    case 'paused':
      return waitForChannel(outcome, data, deps)
    case 'rejected':
      return giveUp(outcome.error, data, deps)
    case 'retry':
      throw outcome.error
  }
}

async function giveUp(cause: unknown, data: IOutboxDispatchData, deps: MailWorkerDeps): Promise<void> {
  collectMetricsEmailsPermanentRejections?.inc()
  await failForGood(deps.outboxRepository, data, OUTBOX_ERROR_CODES.PROVIDER_PERMANENT, { cause })
}

async function eraseEvent({ publicId, dispatchVersion }: IOutboxDispatchData, deps: MailWorkerDeps): Promise<void> {
  unwrap(await deps.outboxRepository.deleteByVersion(publicId, dispatchVersion))
}

async function waitForChannel(
  { until, reason }: Extract<SendOutcome, { kind: 'paused' }>,
  data: IOutboxDispatchData,
  deps: MailWorkerDeps,
): Promise<void> {
  if (data.expiresAt && new Date(data.expiresAt) <= until) {
    await dropLateEmail(data, deps, 'channel_paused')
    return
  }

  unwrap(
    await deps.outboxRepository.revertSendingToPending({
      publicId: data.publicId,
      expectedVersion: data.dispatchVersion,
      nextAttemptAt: until,
      lastErrorCode: OUTBOX_ERROR_CODES[reason],
      refundAttempt: true,
    }),
  )
}

/** Only password resets expire: a dead link is never sent, and each one lost is counted for the alert. */
async function dropLateEmail(
  data: IOutboxDispatchData,
  deps: MailWorkerDeps,
  reason: 'too_late' | 'channel_paused',
): Promise<void> {
  await eraseEvent(data, deps)
  collectMetricsOutboxEventsExpired?.inc({ reason })
  logger.warn({ publicId: data.publicId, reason }, WORKER_LOGS.EXPIRED_JOB_SKIPPED)
}

const LOST_WORKER = 'job stalled more than allowable limit'

function isLastTry(job: MailJob, error: Error): boolean {
  return error instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1)
}

/**
 * Runs when a try of a job failed. BullMQ tries it again by itself; after the last try
 * the event goes back to Postgres to wait for its next cycle. Never throws: an event
 * left in SENDING is taken over by the recovery cycle.
 */
export function createJobFailureHandler(outboxRepository: IOutboxRepository) {
  return async (job: MailJob | undefined, error: Error): Promise<void> => {
    logger.error({ jobId: job?.id, ...describeError(error) }, WORKER_LOGS.SEND_FAILED)
    if (!job || !isLastTry(job, error)) return

    const reason = error.message.includes(LOST_WORKER)
      ? OUTBOX_ERROR_CODES.WORKER_LOST
      : OUTBOX_ERROR_CODES.TRANSIENT_RETRY
    try {
      await endCycle(outboxRepository, job.data, reason, error)
    } catch (handlerError) {
      logger.error({ jobId: job.id, err: handlerError }, WORKER_LOGS.FAILURE_HANDLER_ERROR)
      captureError(handlerError, { jobId: job.id })
    }
  }
}

export function startMailWorker(outboxRepository: IOutboxRepository) {
  const workerConnection = createWorkerConnection()
  attachRedisLogger(workerConnection, 'MailWorker')

  const worker = new Worker<IOutboxDispatchData>(
    QUEUE.NAMES.MAIL,
    createMailJobProcessor({
      outboxRepository,
      channelControl: new PrismaMailChannelControlRepository(),
      suppressions: new PrismaEmailSuppressionRepository(),
    }),
    {
      connection: workerConnection,
      concurrency: WORKER_CONSTANTS.MAIL.CONCURRENCY_LIMIT,
      lockDuration: WORKER_CONSTANTS.MAIL.LOCK_DURATION_MS,
      stalledInterval: WORKER_CONSTANTS.MAIL.STALLED_INTERVAL_MS,
      limiter: {
        max: env.MAIL_RATE_LIMIT_MAX,
        duration: env.MAIL_RATE_LIMIT_DURATION_MS,
      },
    },
  )

  logWorkerErrors(worker, 'MailWorker')
  const onJobFailed = createJobFailureHandler(outboxRepository)
  worker.on('failed', (job, error) => {
    void onJobFailed(job, error)
  })

  return worker
}
