import { Job, Worker, UnrecoverableError } from 'bullmq'
import { makeSendEmailUseCase } from '@infra/mail/factories/make-send-email.service'
import { attachRedisLogger } from '@infra/redis/connections/redis-bullMQ-connection'
import { logWorkerErrors } from '@infra/redis/connections/log-worker-errors'
import { logger } from '@infra/logger'
import { createWorkerConnection, getRedisCache } from '@infra/redis/clients/clients'
import { IOutboxRepository, IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { IMailChannelControlRepository } from '@infra/mail/repositories/mail-channel-control-repository.interface'
import { PrismaMailChannelControlRepository } from '@infra/mail/repositories/prisma-mail-channel-control.repository'
import { IEmailSuppressionRepository } from '@infra/mail/repositories/email-suppression-repository.interface'
import { PrismaEmailSuppressionRepository } from '@infra/mail/repositories/prisma-email-suppression.repository'
import { createPermanentMailError } from '@infra/mail/http-mail-helpers'
import { isErr } from '@common/utils/result'
import { JobAlreadyProcessingError } from '@infra/mail/errors/job-already-processing-error'
import { SmtpDispatchError } from '@infra/mail/errors/smtp-dispatch-error'
import { InfrastructureError } from '@common/errors/infrastructure-error'
import { IOutboxDispatchData } from '@infra/outbox/interfaces/outbox-dispatch-data.interface'
import { IMailJobData } from '@infra/mail/interfaces/mail-job-data.interface'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { REDIS_CONSTANTS } from '@common/messages/constants/redis/redis'
import { WORKER_CONSTANTS } from '@common/messages/constants/workers/workers'
import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { WORKER_LOGS } from '@common/messages/constants/logs/worker'
import { captureError } from '@infra/sentry/capture'
import { env } from '@config/env/index'
import { computeOutboxNextAttemptAt, OUTBOX_ERROR_CODES } from '@infra/outbox/policies/outbox-retry-policy'
import {
  BatchPartition,
  RecipientSendAttempt,
  classifySendFailure,
  deleteEventSafely,
  markTerminalFailedSafely,
  partitionBatchAttempts,
  resolveMailChannel,
  resolveRecipientKey,
  revertToPendingSafely,
} from './mail-batch-outcome'
import {
  collectMetricsEmailsSent,
  collectMetricsEmailsFailed,
  collectMetricsEmailsSkipped,
  collectMetricsEmailBatchDuration,
  collectMetricsEmailsPermanentRejections,
} from '@infra/metrics/email-metrics'

type JobLogger = typeof logger
type MailJob = Job<IOutboxDispatchData>
type RedisCache = ReturnType<typeof getRedisCache>

interface MailBatchContext {
  job: MailJob
  outboxRepository: IOutboxRepository
  childLogger: JobLogger
  redisCache: RedisCache
  idempotencyKey: string
  channelControl?: IMailChannelControlRepository
  suppressionRepo?: IEmailSuppressionRepository
}

export function createMailJobProcessor(
  outboxRepository: IOutboxRepository,
  channelControl?: IMailChannelControlRepository,
  suppressionRepo?: IEmailSuppressionRepository,
) {
  return async (job: MailJob): Promise<void> => {
    const { publicId, dispatchVersion } = job.data
    const childLogger = logger.child({ jobId: job.id, publicId })
    const redisCache = getRedisCache()
    const idempotencyKey = `${REDIS_CONSTANTS.KEYS.IDEMPOTENCY_EMAIL_PREFIX}${publicId}`
    const ctx: MailBatchContext = {
      job,
      outboxRepository,
      childLogger,
      redisCache,
      idempotencyKey,
      channelControl,
      suppressionRepo,
    }

    if (await discardIfExpired(job, outboxRepository, childLogger)) return
    if (await alreadyHandled(job, outboxRepository, childLogger, redisCache, idempotencyKey)) return

    const completedBatch = await sendBatch(ctx)
    if (!completedBatch) return

    const deleteResult = await deleteEventSafely(outboxRepository, publicId, dispatchVersion)
    if (isErr(deleteResult)) throw deleteResult.error

    childLogger.info('OutboxEvent deletado com sucesso do banco de dados')
  }
}

async function discardIfExpired(
  job: MailJob,
  outboxRepository: IOutboxRepository,
  childLogger: JobLogger,
): Promise<boolean> {
  if (!job.data.expiresAt || new Date(job.data.expiresAt).getTime() > Date.now()) {
    return false
  }

  childLogger.warn(WORKER_LOGS.EXPIRED_JOB_SKIPPED)
  const deleteResult = await outboxRepository.delete(job.data.publicId)
  if (isErr(deleteResult)) throw deleteResult.error

  collectMetricsEmailsSkipped?.inc({ reason: 'expired' })
  return true
}

async function alreadyHandled(
  job: MailJob,
  outboxRepository: IOutboxRepository,
  childLogger: JobLogger,
  redisCache: RedisCache,
  idempotencyKey: string,
): Promise<boolean> {
  const acquired = await redisCache.set(
    idempotencyKey,
    'processing',
    'EX',
    WORKER_CONSTANTS.IDEMPOTENCY_TTL.PROCESSING_SECONDS,
    'NX',
  )
  if (acquired) return false

  const status = await redisCache.get(idempotencyKey)
  if (status !== 'completed') {
    collectMetricsEmailsSkipped?.inc({ reason: 'processing' })
    throw new JobAlreadyProcessingError()
  }

  childLogger.warn(WORKER_LOGS.BATCH_ALREADY_SENT)
  const deleteResult = await deleteEventSafely(outboxRepository, job.data.publicId, job.data.dispatchVersion)
  if (isErr(deleteResult)) throw deleteResult.error

  collectMetricsEmailsSkipped?.inc({ reason: 'already_sent' })
  return true
}

async function sendBatch(ctx: MailBatchContext): Promise<boolean> {
  try {
    const outcome = await dispatchAndEvaluate(ctx)
    if (outcome === 'deferred') {
      await ctx.redisCache.del(ctx.idempotencyKey)
      return false
    }

    ctx.childLogger.info('Lote de e-mails processado com sucesso.')
    await ctx.redisCache.set(ctx.idempotencyKey, 'completed', 'EX', WORKER_CONSTANTS.IDEMPOTENCY_TTL.COMPLETED_SECONDS)
    return true
  } catch (err) {
    await ctx.redisCache.del(ctx.idempotencyKey)
    if (err instanceof InfrastructureError || isUnrecoverable(err)) throw err
    throw new SmtpDispatchError(err)
  }
}

async function dispatchAndEvaluate(ctx: MailBatchContext): Promise<'completed' | 'deferred'> {
  const { emails } = ctx.job.data
  ctx.childLogger.info(`Processando lote de ${emails.length} e-mails...`)

  const end = collectMetricsEmailBatchDuration?.startTimer()
  const attempts = await Promise.all(emails.map((email) => sendSingleRecipient(ctx, email)))
  end?.()

  const partition = partitionBatchAttempts(attempts)
  recordPartitionMetrics(partition)

  return finalizePartition(ctx.job, ctx.outboxRepository, ctx.childLogger, partition)
}

async function isAlreadySentRecipient(
  email: IMailJobData,
  recipientIdemKey: string,
  redisCache: RedisCache,
): Promise<boolean> {
  if (!email.recipientKey) return false
  return (await redisCache.get(recipientIdemKey)) === 'completed'
}

function makeSuppressedAttempt(
  email: IMailJobData,
  recipientKey: string,
  channel: 'brevo' | 'cloudflare-worker',
): RecipientSendAttempt {
  collectMetricsEmailsSkipped?.inc({ reason: 'suppressed' })
  return {
    email,
    recipientKey,
    channel,
    kind: 'permanent',
    error: createPermanentMailError(`Suppressed recipient skipped before Brevo call: ${email.to}`),
  }
}

async function sendSingleRecipient(ctx: MailBatchContext, email: IMailJobData): Promise<RecipientSendAttempt> {
  const recipientKey = resolveRecipientKey(email)
  const channel = resolveMailChannel(email)
  const recipientIdemKey = `${REDIS_CONSTANTS.KEYS.IDEMPOTENCY_EMAIL_PREFIX}${ctx.job.data.publicId}:${recipientKey}`

  if (await isAlreadySentRecipient(email, recipientIdemKey, ctx.redisCache)) {
    return { email, recipientKey, channel, kind: 'skipped' }
  }
  if (channel === 'brevo' && (await isRecipientSuppressed(email.to, ctx.suppressionRepo))) {
    return makeSuppressedAttempt(email, recipientKey, channel)
  }
  const pausedUntil = await checkChannelPaused(channel, ctx.channelControl)
  if (pausedUntil) {
    return { email, recipientKey, channel, kind: 'quota_paused', resumeAt: pausedUntil }
  }

  return executeRecipientSend(ctx, email, recipientKey, channel, recipientIdemKey)
}

async function isRecipientSuppressed(email: string, suppressionRepo?: IEmailSuppressionRepository): Promise<boolean> {
  if (!suppressionRepo) return false
  const res = await suppressionRepo.isSuppressed(email)
  return !isErr(res) && res.value
}

async function checkChannelPaused(
  channel: 'brevo' | 'cloudflare-worker',
  channelControl?: IMailChannelControlRepository,
): Promise<Date | null> {
  if (!channelControl) return null
  const stateResult = await channelControl.getChannelState(channel)
  if (!isErr(stateResult) && stateResult.value.paused && stateResult.value.pausedUntil) {
    return stateResult.value.pausedUntil
  }
  return null
}

async function executeRecipientSend(
  ctx: MailBatchContext,
  email: IMailJobData,
  recipientKey: string,
  channel: 'brevo' | 'cloudflare-worker',
  recipientIdemKey: string,
): Promise<RecipientSendAttempt> {
  try {
    const result = await makeSendEmailUseCase().execute(email)
    if (!isErr(result)) {
      if (email.recipientKey) {
        await ctx.redisCache.set(
          recipientIdemKey,
          'completed',
          'EX',
          WORKER_CONSTANTS.IDEMPOTENCY_TTL.COMPLETED_SECONDS,
        )
      }
      await ctx.channelControl?.recordSuccess(channel)
      return { email, recipientKey, channel, kind: 'sent' }
    }
    return await handleRecipientFailure(email, result.error, ctx.channelControl)
  } catch (thrown) {
    return handleRecipientFailure(email, thrown, ctx.channelControl)
  }
}

async function handleRecipientFailure(
  email: IMailJobData,
  error: unknown,
  channelControl?: IMailChannelControlRepository,
): Promise<RecipientSendAttempt> {
  const attempt = classifySendFailure(email, error, isPermanentSmtpError)
  if (attempt.kind === 'quota_paused' && attempt.resumeAt) {
    await channelControl?.pauseChannel(attempt.channel, attempt.resumeAt, OUTBOX_ERROR_CODES.BREVO_QUOTA_EXCEEDED)
  }
  return attempt
}

function recordFailedAttemptMetrics(failures: readonly RecipientSendAttempt[]): void {
  for (const failure of failures) {
    collectMetricsEmailsFailed?.inc({
      error_type: failure.error instanceof InfrastructureError ? 'infra' : 'smtp',
    })
  }
}

function recordPartitionMetrics(partition: BatchPartition): void {
  const sentCount = partition.succeeded.filter((item) => item.kind === 'sent').length
  if (sentCount > 0) collectMetricsEmailsSent?.inc(sentCount)

  recordFailedAttemptMetrics([...partition.permanent, ...partition.transient, ...partition.quotaPaused])
  if (partition.permanent.length > 0) collectMetricsEmailsPermanentRejections?.inc(partition.permanent.length)
}

async function finalizePartition(
  job: MailJob,
  outboxRepository: IOutboxRepository,
  childLogger: JobLogger,
  partition: BatchPartition,
): Promise<'completed' | 'deferred'> {
  const failedCount = partition.permanent.length + partition.transient.length + partition.quotaPaused.length
  if (failedCount === 0) return 'completed'

  if (partition.transient.length === 0 && partition.quotaPaused.length > 0) {
    await deferQuotaPausedBatch(job, outboxRepository, partition)
    return 'deferred'
  }

  if (partition.transient.length === 0 && partition.permanent.length > 0) {
    await failPermanentBatch(job, outboxRepository, partition)
  }

  await persistSelectiveRetry(job, outboxRepository, childLogger, partition)
  throw partition.transient[0].error
}

async function deferQuotaPausedBatch(
  job: MailJob,
  outboxRepository: IOutboxRepository,
  partition: BatchPartition,
): Promise<void> {
  const pendingKeys = partition.quotaPaused.map((item) => item.recipientKey)
  const permanentKeys = partition.permanent.map((item) => item.recipientKey)
  const revertRes = await revertToPendingSafely(
    outboxRepository,
    {
      publicId: job.data.publicId,
      dispatchVersion: job.data.dispatchVersion,
      nextAttemptAt: partition.earliestResumeAt,
      lastErrorCode: OUTBOX_ERROR_CODES.BREVO_QUOTA_EXCEEDED,
      decrementAttempt: true,
      pendingRecipients: pendingKeys,
      ...(permanentKeys.length > 0 ? { permanentRecipientKeys: permanentKeys } : {}),
    },
    IOutboxEventStatus.PENDING,
  )
  if (isErr(revertRes)) throw revertRes.error
}

async function failPermanentBatch(
  job: MailJob,
  outboxRepository: IOutboxRepository,
  partition: BatchPartition,
): Promise<never> {
  const permanentKeys = partition.permanent.map((item) => item.recipientKey)
  await markTerminalFailedSafely(
    outboxRepository,
    {
      publicId: job.data.publicId,
      dispatchVersion: job.data.dispatchVersion,
      fromStatus: IOutboxEventStatus.SENDING,
      lastErrorCode: OUTBOX_ERROR_CODES.PROVIDER_PERMANENT,
      permanentRecipientKeys: permanentKeys,
      pendingRecipients: [],
    },
    IOutboxEventStatus.FAILED,
  )
  const firstError = partition.permanent[0].error
  const message = firstError instanceof Error ? firstError.message : String(firstError)
  throw new UnrecoverableError(message)
}

async function saveRecipientProgress(
  outboxRepository: IOutboxRepository,
  job: MailJob,
  pendingKeys: string[],
  permanentKeys: string[],
): Promise<boolean> {
  const { publicId, dispatchVersion } = job.data
  if (dispatchVersion !== undefined && outboxRepository.updateRecipientProgress) {
    const res = await outboxRepository.updateRecipientProgress({
      publicId,
      expectedVersion: dispatchVersion,
      pendingRecipients: pendingKeys,
      ...(permanentKeys.length > 0 ? { permanentRecipientKeys: permanentKeys } : {}),
    })
    return !isErr(res)
  }
  const res = await outboxRepository.updatePendingRecipients(publicId, pendingKeys)
  return !isErr(res)
}

async function persistSelectiveRetry(
  job: MailJob,
  outboxRepository: IOutboxRepository,
  childLogger: JobLogger,
  partition: BatchPartition,
): Promise<void> {
  if (partition.succeeded.length === 0 && partition.permanent.length === 0) return

  const remaining = [...partition.transient, ...partition.quotaPaused]
  const pendingKeys = remaining.map((item) => item.recipientKey)
  const permanentKeys = partition.permanent.map((item) => item.recipientKey)

  childLogger.warn(
    { successCount: partition.succeeded.length, failureCount: remaining.length + partition.permanent.length },
    WORKER_LOGS.PARTIAL_BATCH_FAILURE,
  )

  const saved = await saveRecipientProgress(outboxRepository, job, pendingKeys, permanentKeys)
  if (!saved) {
    childLogger.error({ publicId: job.data.publicId }, WORKER_LOGS.PENDING_RECIPIENTS_UPDATE_FAILED)
    return
  }

  try {
    await job.updateData({ ...job.data, emails: remaining.map((item) => item.email) })
  } catch {
    childLogger.error({ publicId: job.data.publicId }, WORKER_LOGS.JOB_DATA_UPDATE_FAILED)
  }
}

interface SmtpErrorLike {
  responseCode?: number
  code?: string
  response?: string
  cause?: unknown
  originalError?: unknown
}

const SMTP_PERMANENT_CODE_MIN = 500
const SMTP_PERMANENT_CODE_MAX = 600

function has5xxResponseCode(code: unknown): boolean {
  return typeof code === 'number' && code >= SMTP_PERMANENT_CODE_MIN && code < SMTP_PERMANENT_CODE_MAX
}

function has5xxResponseText(response: unknown): boolean {
  return typeof response === 'string' && /^5\d\d/.test(response.trim())
}

function matchesPermanentCriteria(target: SmtpErrorLike): boolean {
  return has5xxResponseCode(target.responseCode) || target.code === 'EENVELOPE' || has5xxResponseText(target.response)
}

function isObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null
}

export function extractCandidates(error: unknown): SmtpErrorLike[] {
  if (!isObject(error)) return []
  const err = error as SmtpErrorLike
  const candidates: SmtpErrorLike[] = [err]
  if (isObject(err.cause)) candidates.push(err.cause)
  if (isObject(err.originalError)) candidates.push(err.originalError)
  return candidates
}

export function isPermanentSmtpError(error: unknown): boolean {
  return extractCandidates(error).some(matchesPermanentCriteria)
}

export function createJobFailureHandler(outboxRepository: IOutboxRepository) {
  return async (job: MailJob | undefined, err: Error): Promise<void> => {
    await handleJobFailure(job, err, outboxRepository)
  }
}

function jobContext(job: MailJob | undefined) {
  return {
    jobId: job?.id,
    publicId: job?.data.publicId,
    dispatchVersion: job?.data.dispatchVersion,
    attemptNumber: job?.data.attemptNumber,
  }
}

async function handleJobFailure(
  job: MailJob | undefined,
  err: Error,
  outboxRepository: IOutboxRepository,
): Promise<void> {
  const context = jobContext(job)
  try {
    if (isTransientBullMQGlitch(err)) {
      logger.warn({ jobId: context.jobId }, WORKER_LOGS.BULLMQ_NETWORK_GLITCH)
      return
    }
    logFailure(job, err)
    if (!isFinalFailure(job, err)) return

    captureError(err, { jobId: context.jobId, publicId: context.publicId })

    if (isUnrecoverable(err)) {
      await markPermanentFromFailureHandler(context, outboxRepository)
      return
    }

    await scheduleNextCycleOrFail(context, outboxRepository)
  } catch (handlerError) {
    logger.error({ jobId: context.jobId, err: handlerError }, WORKER_LOGS.FAILURE_HANDLER_ERROR)
    captureError(handlerError, { jobId: context.jobId })
  }
}

async function markPermanentFromFailureHandler(
  context: ReturnType<typeof jobContext>,
  outboxRepository: IOutboxRepository,
): Promise<void> {
  if (!context.publicId) return
  await markTerminalFailedSafely(
    outboxRepository,
    {
      publicId: context.publicId,
      dispatchVersion: context.dispatchVersion,
      fromStatus: IOutboxEventStatus.SENDING,
      lastErrorCode: OUTBOX_ERROR_CODES.PROVIDER_PERMANENT,
    },
    IOutboxEventStatus.FAILED,
  )
}

async function markExhaustedTerminal(
  publicId: string,
  dispatchVersion: number | undefined,
  outboxRepository: IOutboxRepository,
): Promise<void> {
  await markTerminalFailedSafely(
    outboxRepository,
    {
      publicId,
      dispatchVersion,
      fromStatus: IOutboxEventStatus.SENDING,
      lastErrorCode: OUTBOX_ERROR_CODES.TRANSIENT_EXHAUSTED,
    },
    IOutboxEventStatus.FAILED,
  )
}

async function scheduleNextCycleOrFail(
  context: ReturnType<typeof jobContext>,
  outboxRepository: IOutboxRepository,
): Promise<void> {
  const { jobId, publicId, dispatchVersion, attemptNumber } = context
  if (!publicId) return

  if (attemptNumber !== undefined && attemptNumber >= OUTBOX_CONSTANTS.THRESHOLDS.MAX_DISPATCH_ATTEMPTS) {
    await markExhaustedTerminal(publicId, dispatchVersion, outboxRepository)
    return
  }

  const nextAttemptAt = attemptNumber !== undefined ? computeOutboxNextAttemptAt(attemptNumber) : null
  const revertResult = await revertToPendingSafely(
    outboxRepository,
    { publicId, dispatchVersion, nextAttemptAt, lastErrorCode: OUTBOX_ERROR_CODES.TRANSIENT_RETRY },
    IOutboxEventStatus.PENDING,
  )

  if (isErr(revertResult)) {
    logger.warn({ jobId, publicId, error: revertResult.error }, WORKER_LOGS.OUTBOX_REVERT_AFTER_FINAL_FAILURE_ERROR)
    captureError(revertResult.error, { jobId, publicId })
    return
  }
  logger.warn({ jobId, publicId }, WORKER_LOGS.OUTBOX_REVERTED_AFTER_FINAL_FAILURE)
}

function isFinalFailure(job: MailJob | undefined, err: Error): boolean {
  if (job == null) return false
  return isUnrecoverable(err) || isStalledFinal(err) || job.attemptsMade >= (job.opts.attempts ?? 1)
}

export function isUnrecoverable(err: unknown): boolean {
  if (err instanceof UnrecoverableError) return true
  if (typeof err !== 'object' || err === null) return false
  return 'name' in err && err.name === 'UnrecoverableError'
}

function isStalledFinal(err: Error): boolean {
  return err.message.includes('job stalled more than allowable limit')
}

function isTransientBullMQGlitch(err: Error): boolean {
  const message = err.message
  return !isStalledFinal(err) && (message.includes('Missing lock') || message.includes('job stalled'))
}

function logFailure(job: MailJob | undefined, err: Error): void {
  const isInfrastructureError = 'body' in err && 'statusCode' in err
  if (!isInfrastructureError) {
    logger.error({ jobId: job?.id, err: err.message }, WORKER_LOGS.GENERIC_WORKER_FAILURE)
    return
  }
  const infraError = err as unknown as InfrastructureError
  logger.error(
    { jobId: job?.id, code: infraError.body.code, cause: infraError.cause },
    `Falha de Infraestrutura: ${infraError.message}`,
  )
}

export function startMailWorker(
  outboxRepository: IOutboxRepository,
  channelControl: IMailChannelControlRepository = new PrismaMailChannelControlRepository(),
  suppressionRepo: IEmailSuppressionRepository = new PrismaEmailSuppressionRepository(),
) {
  const workerConnection = createWorkerConnection()
  attachRedisLogger(workerConnection, 'MailWorker')

  const worker = new Worker<IOutboxDispatchData>(
    QUEUE.NAMES.MAIL,
    createMailJobProcessor(outboxRepository, channelControl, suppressionRepo),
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
  worker.on('failed', (job, err) => {
    void onJobFailed(job, err)
  })

  return worker
}
