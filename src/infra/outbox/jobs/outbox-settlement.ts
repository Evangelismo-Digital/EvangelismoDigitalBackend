import { isErr } from '@common/utils/result'
import { OUTBOX_LOGS } from '@common/messages/constants/logs/outbox'
import { describeError } from '@common/utils/describe-error'
import { logger } from '@infra/logger'
import { collectMetricsOutboxEventsMarkedAsTerminalFail } from '@infra/metrics/outbox-metrics'
import {
  computeOutboxNextAttemptAt,
  OUTBOX_ERROR_CODES,
  type OutboxErrorCode,
  type TerminalErrorCode,
} from '@infra/outbox/policies/outbox-retry-policy'
import { IOutboxEventStatus, type IOutboxRepository } from '@infra/outbox/repositories/outbox-repository.interface'
import { captureError } from '@infra/sentry/capture'

/** The right to change an event: whoever claimed it, at that version. */
export interface OutboxClaim {
  readonly publicId: string
  readonly dispatchVersion: number
}

/**
 * The only way an event becomes FAILED, so each one is counted and reported exactly once.
 * Throws when the database does not answer; does nothing when the event is no longer the caller's.
 */
export async function failForGood(
  repository: IOutboxRepository,
  { publicId, dispatchVersion }: OutboxClaim,
  reason: TerminalErrorCode,
  { fromStatus = IOutboxEventStatus.SENDING, cause }: { fromStatus?: IOutboxEventStatus; cause?: unknown } = {},
): Promise<void> {
  const failed = await repository.markTerminalFailed({
    publicId,
    fromStatus,
    expectedVersion: dispatchVersion,
    lastErrorCode: reason,
    failedAt: new Date(),
  })
  if (isErr(failed)) throw failed.error
  if (failed.value) reportFailure(publicId, reason, cause)
}

function reportFailure(publicId: string, reason: TerminalErrorCode, cause: unknown): void {
  collectMetricsOutboxEventsMarkedAsTerminalFail?.inc({ reason })
  logger.error({ publicId, reason, ...describeError(cause) }, OUTBOX_LOGS.MARKED_FAILED)
  captureError(cause ?? new Error(OUTBOX_LOGS.MARKED_FAILED), { publicId, reason })
}

/** A cycle that did not deliver: the event waits for the next one, or fails after the last. */
export async function endCycle(
  repository: IOutboxRepository,
  claim: OutboxClaim & { readonly attemptNumber: number },
  reason: OutboxErrorCode,
  cause?: unknown,
): Promise<void> {
  const nextAttemptAt = computeOutboxNextAttemptAt(claim.attemptNumber)
  if (!nextAttemptAt) {
    await failForGood(repository, claim, OUTBOX_ERROR_CODES.TRANSIENT_EXHAUSTED, { cause })
    return
  }

  const reverted = await repository.revertSendingToPending({
    publicId: claim.publicId,
    expectedVersion: claim.dispatchVersion,
    nextAttemptAt,
    lastErrorCode: reason,
  })
  if (isErr(reverted)) throw reverted.error
  logger.warn(
    { publicId: claim.publicId, reason, nextAttemptAt, ...describeError(cause) },
    OUTBOX_LOGS.DISPATCH_REVERTED,
  )
}
