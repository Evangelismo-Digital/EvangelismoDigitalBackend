import { OUTBOX_CONSTANTS, OUTBOX_CONSTANTS as OUTBOX_CFG } from '@common/messages/constants/outbox/outbox'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { logger } from '@infra/logger'
import { getMailQueue } from '@infra/mail/queue/mail-queue'
import { withDistributedLock } from '@infra/distributed-lock/with-distributed-lock'
import { OutboxDispatchStrategyRegistry } from './outbox-dispatch-strategy-registry'
import { isErr } from '@common/utils/result'
import {
  IOutboxRepository,
  IOutboxEvent,
  IOutboxEventStatus,
} from '@infra/outbox/repositories/outbox-repository.interface'
import { IMailJobData } from '@infra/mail/interfaces/mail-job-data.interface'
import { OUTBOX_LOGS } from '@common/messages/constants/logs/outbox'
import { captureError } from '@infra/sentry/capture'
import { computeOutboxNextAttemptAt, OUTBOX_ERROR_CODES } from '@infra/outbox/policies/outbox-retry-policy'
import {
  markTerminalFailedSafely,
  resolveRecipientKey,
  revertToPendingSafely,
} from '@infra/mail/workers/mail-batch-outcome'
import {
  collectMetricsOutboxEventsDispatched,
  collectMetricsOutboxEventsClaimed,
  collectMetricsOutboxEventsReverted,
  collectMetricsOutboxEventsRevertFailed,
  collectMetricsOutboxEventsMarkedAsTerminalFail,
  collectMetricsOutboxEventsExpired,
  collectMetricsOutboxEventsStuckSendingEventsRecovered,
} from '@infra/metrics/outbox-metrics'

export type OutboxProcessOutcome =
  'dispatched' | 'expired' | 'terminal' | 'contention' | 'deferred' | 'not_found' | 'reverted'

export class OutboxProcessor {
  private readonly LOCK_KEY = OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_PROCESSOR
  private readonly LOCK_TTL_MS = OUTBOX_CONSTANTS.LOCK_TTL_MS.DEFAULT

  constructor(
    private readonly outboxRepository: IOutboxRepository,
    private readonly dispatchRegistry: OutboxDispatchStrategyRegistry,
  ) {}

  async processByPublicId(publicId: string): Promise<OutboxProcessOutcome> {
    const found = await this.outboxRepository.findByPublicId(publicId)
    if (isErr(found)) throw found.error
    const event = found.value
    if (!event || event.status !== IOutboxEventStatus.PENDING) return 'not_found'
    return this.processEventWithOutcome(event)
  }

  async processPendingEvents(): Promise<void> {
    await withDistributedLock({
      lockKey: this.LOCK_KEY,
      ttlMs: this.LOCK_TTL_MS,
      skippedMessage: OUTBOX_LOGS.SKIPPED_ANOTHER_RUNNING,
      work: async (renew) => {
        const pendingEventsResult = await this.outboxRepository.findPending(OUTBOX_CFG.THRESHOLDS.PENDING_FETCH_LIMIT)
        if (isErr(pendingEventsResult)) throw pendingEventsResult.error

        const pendingEvents = pendingEventsResult.value
        if (pendingEvents.length === 0) return

        logger.info(`Processando ${pendingEvents.length} eventos pendentes da Outbox...`)
        for (const event of pendingEvents) {
          await renew()
          await this.processSingleEvent(event)
        }
      },
    })
  }

  async processStuckSendingEvents(): Promise<void> {
    await withDistributedLock({
      lockKey: OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_RECOVERY,
      ttlMs: this.LOCK_TTL_MS,
      work: async (renew) => {
        const thresholdDate = new Date(Date.now() - OUTBOX_CFG.THRESHOLDS.STUCK_SENDING_MS)
        const stuckEventsResult = await this.outboxRepository.findStuck(
          thresholdDate,
          OUTBOX_CFG.THRESHOLDS.STUCK_FETCH_LIMIT,
        )
        if (isErr(stuckEventsResult)) throw stuckEventsResult.error

        const stuckEvents = stuckEventsResult.value
        if (stuckEvents.length === 0) return

        logger.warn(`Encontrados ${stuckEvents.length} eventos travados em SENDING. Iniciando recuperação...`)
        for (const event of stuckEvents) {
          await renew()
          await this.processSingleEvent(event, thresholdDate)
        }
      },
    })
  }

  async processSingleEvent(event: IOutboxEvent, stuckBefore?: Date): Promise<void> {
    await this.processEventWithOutcome(event, stuckBefore)
  }

  async processEventWithOutcome(event: IOutboxEvent, stuckBefore?: Date): Promise<OutboxProcessOutcome> {
    const blocked = await this.evaluatePreconditions(event)
    if (blocked) return blocked

    // Capture version & attempts BEFORE claim() because in-memory test doubles mutate in-place
    const observedVersion = event.dispatchVersion ?? 0
    const observedAttempts = event.attempts

    const claimed = await this.tryClaimEvent(event, stuckBefore)
    if (!claimed) return 'contention'

    if (stuckBefore) collectMetricsOutboxEventsStuckSendingEventsRecovered?.inc()
    return this.dispatchOrRevert(event, observedVersion + 1, observedAttempts + 1)
  }

  private async evaluatePreconditions(event: IOutboxEvent): Promise<OutboxProcessOutcome | null> {
    if (isExpired(event)) {
      await this.discardExpired(event)
      return 'expired'
    }
    if (event.attempts >= OUTBOX_CFG.THRESHOLDS.MAX_DISPATCH_ATTEMPTS) {
      await this.markPoisoned(event)
      return 'terminal'
    }
    return isFutureBackoff(event) ? 'deferred' : null
  }

  private async tryClaimEvent(event: IOutboxEvent, stuckBefore?: Date): Promise<boolean> {
    const claimResult = await this.outboxRepository.claim({
      publicId: event.publicId,
      fromStatus: event.status,
      ...(event.dispatchVersion !== undefined ? { expectedVersion: event.dispatchVersion } : {}),
      stuckBefore,
      maxAttempts: OUTBOX_CFG.THRESHOLDS.MAX_DISPATCH_ATTEMPTS,
    })

    if (isErr(claimResult)) {
      logger.error({ publicId: event.publicId, error: claimResult.error }, OUTBOX_LOGS.STATUS_UPDATE_FAILED)
      return false
    }

    if (!claimResult.value) {
      collectMetricsOutboxEventsClaimed?.inc({ outcome: 'contention' })
      logger.info({ publicId: event.publicId }, 'Evento não reivindicado (já em processamento ou em disputa). Pulando.')
      return false
    }

    collectMetricsOutboxEventsClaimed?.inc({ outcome: 'claimed' })
    return true
  }

  private async discardExpired(event: IOutboxEvent): Promise<void> {
    const deleteResult = await this.outboxRepository.delete(event.publicId)
    if (isErr(deleteResult)) {
      logger.error({ publicId: event.publicId, error: deleteResult.error }, OUTBOX_LOGS.EXPIRED_EVENT_DELETE_ERROR)
      captureError(deleteResult.error, { publicId: event.publicId })
      return
    }
    collectMetricsOutboxEventsExpired?.inc()
    logger.info({ publicId: event.publicId, type: event.type }, OUTBOX_LOGS.EXPIRED_EVENT_DELETED)
  }

  private async markPoisoned(event: IOutboxEvent): Promise<void> {
    const failResult = await markTerminalFailedSafely(
      this.outboxRepository,
      {
        publicId: event.publicId,
        dispatchVersion: event.dispatchVersion,
        lastErrorCode: OUTBOX_ERROR_CODES.TRANSIENT_EXHAUSTED,
      },
      IOutboxEventStatus.FAILED,
    )

    if (isErr(failResult)) {
      logger.error({ publicId: event.publicId, error: failResult.error }, OUTBOX_LOGS.FAILED_MARK_ERROR)
      captureError(failResult.error, { publicId: event.publicId })
      return
    }

    collectMetricsOutboxEventsMarkedAsTerminalFail?.inc()
    logger.warn({ publicId: event.publicId, attempts: event.attempts }, OUTBOX_LOGS.MARKED_FAILED)
    captureError(new Error(OUTBOX_LOGS.MARKED_FAILED), { publicId: event.publicId, attempts: event.attempts })
  }

  private async dispatchOrRevert(
    event: IOutboxEvent,
    claimedVersion: number,
    claimedAttempt: number,
  ): Promise<OutboxProcessOutcome> {
    try {
      await this.dispatchToBullMQ(event, claimedVersion, claimedAttempt)
      collectMetricsOutboxEventsDispatched?.inc()
      return 'dispatched'
    } catch (error) {
      await this.revertAfterDispatchError(event, claimedVersion, claimedAttempt, error)
      return 'reverted'
    }
  }

  private async revertAfterDispatchError(
    event: IOutboxEvent,
    claimedVersion: number,
    claimedAttempt: number,
    error: unknown,
  ): Promise<void> {
    const revertResult = await this.persistDispatchRevert(event.publicId, claimedVersion, claimedAttempt)

    if (isErr(revertResult)) {
      collectMetricsOutboxEventsRevertFailed?.inc()
      logger.error({ publicId: event.publicId, error: revertResult.error }, OUTBOX_LOGS.REVERT_FATAL)
      captureError(revertResult.error, { publicId: event.publicId })
      return
    }

    collectMetricsOutboxEventsReverted?.inc()
    logger.error({ publicId: event.publicId, error }, OUTBOX_LOGS.DISPATCH_REVERTED)
  }

  private persistDispatchRevert(publicId: string, claimedVersion: number, claimedAttempt: number) {
    const nextAttemptAt = computeOutboxNextAttemptAt(claimedAttempt)
    if (nextAttemptAt === null) {
      return markTerminalFailedSafely(
        this.outboxRepository,
        {
          publicId,
          dispatchVersion: claimedVersion,
          fromStatus: IOutboxEventStatus.SENDING,
          lastErrorCode: OUTBOX_ERROR_CODES.ENQUEUE_FAILED,
        },
        IOutboxEventStatus.FAILED,
      )
    }
    return revertToPendingSafely(
      this.outboxRepository,
      { publicId, dispatchVersion: claimedVersion, nextAttemptAt, lastErrorCode: OUTBOX_ERROR_CODES.ENQUEUE_FAILED },
      IOutboxEventStatus.PENDING,
    )
  }

  private async dispatchToBullMQ(event: IOutboxEvent, claimedVersion: number, claimedAttempt: number): Promise<void> {
    const strategyResult = this.dispatchRegistry.resolve(event.type)
    if (isErr(strategyResult)) throw strategyResult.error

    const planResult = await strategyResult.value.buildDispatch(event)
    if (isErr(planResult)) throw planResult.error

    const { emails, jobOptions } = planResult.value
    const finalEmails = selectEmailsToDispatch(event, emails)

    await getMailQueue().add(
      QUEUE.JOBS.OUTBOX_DISPATCH,
      {
        publicId: event.publicId,
        emails: finalEmails,
        dispatchVersion: claimedVersion,
        attemptNumber: claimedAttempt,
        ...(event.expiresAt ? { expiresAt: new Date(event.expiresAt).toISOString() } : {}),
      },
      { jobId: event.publicId, ...jobOptions },
    )
  }
}

function selectEmailsToDispatch(event: IOutboxEvent, emails: IMailJobData[]): IMailJobData[] {
  const permanentKeys = new Set(event.permanentRecipientKeys ?? [])
  const nonPermanent = emails.filter((e) => !permanentKeys.has(resolveRecipientKey(e)) && !permanentKeys.has(e.to))

  if (event.pendingRecipients.length === 0) return nonPermanent

  const pendingSet = new Set(event.pendingRecipients)
  const filtered = nonPermanent.filter((e) => pendingSet.has(resolveRecipientKey(e)) || pendingSet.has(e.to))
  if (filtered.length > 0) return filtered

  logger.warn({ publicId: event.publicId }, OUTBOX_LOGS.PENDING_RECIPIENTS_UNRESOLVED)
  return nonPermanent
}

function isExpired(event: IOutboxEvent): boolean {
  return Boolean(event.expiresAt) && new Date(event.expiresAt as Date).getTime() <= Date.now()
}

function isFutureBackoff(event: IOutboxEvent): boolean {
  return (
    event.status === IOutboxEventStatus.PENDING &&
    Boolean(event.nextAttemptAt) &&
    new Date(event.nextAttemptAt as Date).getTime() > Date.now()
  )
}
