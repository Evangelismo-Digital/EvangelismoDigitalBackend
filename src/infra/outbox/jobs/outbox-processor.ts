import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { logger } from '@infra/logger'
import { getMailQueue } from '@infra/mail/queue/mail-queue'
import { OutboxDispatchStrategyRegistry } from './outbox-dispatch-strategy-registry'
import { isErr } from '@common/utils/result'
import {
  IOutboxRepository,
  IOutboxEvent,
  IOutboxEventStatus,
} from '@infra/outbox/repositories/outbox-repository.interface'
import { OUTBOX_LOGS } from '@common/messages/constants/logs/outbox'
import { OUTBOX_ERROR_CODES, type OutboxErrorCode } from '@infra/outbox/policies/outbox-retry-policy'
import type { IOutboxDispatchPlan } from '@infra/outbox/interfaces/outbox-dispatch-strategy.interface'
import { withEnqueueTimeout } from '@infra/outbox/queue/enqueue-timeout'
import {
  collectMetricsOutboxEventsDispatched,
  collectMetricsOutboxEventsClaimed,
  collectMetricsOutboxEventsReverted,
  collectMetricsOutboxEventsRevertFailed,
  collectMetricsOutboxEventsExpired,
  collectMetricsOutboxEventsStuckSendingEventsRecovered,
} from '@infra/metrics/outbox-metrics'
import { endCycle, failForGood, type OutboxClaim } from './outbox-settlement'

/** `contention`: someone else has the event. `deferred`: its wait is not over. `reverted`: it will be tried again. */
export type OutboxProcessOutcome =
  'dispatched' | 'expired' | 'terminal' | 'contention' | 'deferred' | 'not_found' | 'reverted'

type HeldClaim = OutboxClaim & { readonly attemptNumber: number }

/**
 * Turns a waiting event into a job of the mail queue. Safe to run in any number of
 * processes: only one wins the claim. Throws when the database does not answer, so
 * the caller never takes a failure for work done.
 */
export class OutboxProcessor {
  constructor(
    private readonly outboxRepository: IOutboxRepository,
    private readonly dispatchRegistry: OutboxDispatchStrategyRegistry,
  ) {}

  async processByPublicId(publicId: string): Promise<OutboxProcessOutcome> {
    const found = await this.outboxRepository.findByPublicId(publicId)
    if (isErr(found)) throw found.error
    if (found.value?.status !== IOutboxEventStatus.PENDING) return 'not_found'
    return this.processEvent(found.value)
  }

  /** `stuckBefore` takes over an event that has been SENDING since then or before. */
  async processEvent(event: IOutboxEvent, stuckBefore?: Date): Promise<OutboxProcessOutcome> {
    const now = new Date()
    const settled = await this.settleWithoutSending(event, now)
    if (settled) return settled

    if (!(await this.claim(event, now, stuckBefore))) return 'contention'
    if (stuckBefore) collectMetricsOutboxEventsStuckSendingEventsRecovered?.inc()

    return this.dispatch(event, {
      publicId: event.publicId,
      dispatchVersion: event.dispatchVersion + 1,
      attemptNumber: event.attempts + 1,
    })
  }

  private async settleWithoutSending(event: IOutboxEvent, now: Date): Promise<OutboxProcessOutcome | null> {
    if (event.expiresAt && event.expiresAt <= now) {
      await this.discardExpired(event)
      return 'expired'
    }
    if (event.attempts >= OUTBOX_CONSTANTS.THRESHOLDS.MAX_DISPATCH_ATTEMPTS) {
      await failForGood(this.outboxRepository, event, OUTBOX_ERROR_CODES.TRANSIENT_EXHAUSTED, {
        fromStatus: event.status,
      })
      return 'terminal'
    }
    return event.nextAttemptAt && event.nextAttemptAt > now ? 'deferred' : null
  }

  private async discardExpired({ publicId, type }: IOutboxEvent): Promise<void> {
    const deleted = await this.outboxRepository.delete(publicId)
    if (isErr(deleted)) throw deleted.error

    collectMetricsOutboxEventsExpired?.inc({ reason: 'too_late' })
    logger.warn({ publicId, type }, OUTBOX_LOGS.EXPIRED_EVENT_DELETED)
  }

  private async claim(event: IOutboxEvent, now: Date, stuckBefore?: Date): Promise<boolean> {
    const claimed = await this.outboxRepository.claim({
      publicId: event.publicId,
      fromStatus: event.status,
      expectedVersion: event.dispatchVersion,
      maxAttempts: OUTBOX_CONSTANTS.THRESHOLDS.MAX_DISPATCH_ATTEMPTS,
      now,
      stuckBefore,
    })
    if (isErr(claimed)) throw claimed.error

    collectMetricsOutboxEventsClaimed?.inc({ outcome: claimed.value ? 'claimed' : 'contention' })
    return claimed.value
  }

  private async dispatch(event: IOutboxEvent, claim: HeldClaim): Promise<OutboxProcessOutcome> {
    const strategy = this.dispatchRegistry.resolve(event.type)
    // Not failed at once: during a deploy, an older worker can meet an event only the new one knows.
    if (isErr(strategy)) return this.revert(claim, OUTBOX_ERROR_CODES.UNKNOWN_EVENT_TYPE, strategy.error)

    try {
      const plan = await strategy.value.buildDispatch(event)
      if (isErr(plan)) {
        // The payload never changes, so trying again would only delay the alert.
        await failForGood(this.outboxRepository, claim, OUTBOX_ERROR_CODES.PAYLOAD_INVALID, { cause: plan.error })
        return 'terminal'
      }
      await this.enqueue(event, claim, plan.value)
    } catch (error) {
      return this.revert(claim, OUTBOX_ERROR_CODES.ENQUEUE_FAILED, error)
    }

    collectMetricsOutboxEventsDispatched?.inc()
    return 'dispatched'
  }

  private async enqueue({ expiresAt }: IOutboxEvent, claim: HeldClaim, plan: IOutboxDispatchPlan): Promise<void> {
    await withEnqueueTimeout(
      getMailQueue().add(
        QUEUE.JOBS.OUTBOX_DISPATCH,
        { ...claim, email: plan.email, expiresAt: expiresAt?.toISOString() },
        { jobId: claim.publicId, ...plan.jobOptions },
      ),
    )
  }

  private async revert(claim: HeldClaim, reason: OutboxErrorCode, cause: unknown): Promise<OutboxProcessOutcome> {
    try {
      await endCycle(this.outboxRepository, claim, reason, cause)
    } catch (error) {
      // Still SENDING, with no job: the recovery cycle takes it over after the stuck limit.
      collectMetricsOutboxEventsRevertFailed?.inc()
      logger.error({ publicId: claim.publicId, err: error }, OUTBOX_LOGS.REVERT_FATAL)
      throw error
    }
    collectMetricsOutboxEventsReverted?.inc()
    return 'reverted'
  }
}
