import { IOutboxRepository, IOutboxEvent } from '@infra/outbox/repositories/outbox-repository.interface'
import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { Result, ok, isErr } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { enqueueOutboxDispatch } from '@infra/outbox/queue/outbox-dispatch-queue'

const PAGE_SIZE = 50

/** What an operator needs to decide. Never the payload: it holds personal data. */
export type FailedEventSummary = Omit<IOutboxEvent, 'payload' | 'sendingAt' | 'nextAttemptAt' | 'dispatchVersion'>

/** `queued`: a worker was told now. `waiting`: the recovery cycle sends it within a minute or two. */
export type RetryOutcome = 'queued' | 'waiting' | 'not_failed'

function toSummary(event: IOutboxEvent): FailedEventSummary {
  const { id, publicId, type, status, attempts, occurredAt, failedAt, expiresAt, lastErrorCode } = event
  return { id, publicId, type, status, attempts, occurredAt, failedAt, expiresAt, lastErrorCode }
}

export async function listFailedOutboxEvents(
  outboxRepository: IOutboxRepository,
  limit = PAGE_SIZE,
): Promise<Result<FailedEventSummary[], AppError>> {
  const failed = await outboxRepository.findFailed(limit)
  return isErr(failed) ? failed : ok(failed.value.map(toSummary))
}

export async function retryFailedOutboxEvent(
  outboxRepository: IOutboxRepository,
  publicId: string,
): Promise<Result<RetryOutcome, AppError>> {
  const reopened = await outboxRepository.retryFailed(publicId)
  if (isErr(reopened)) return reopened
  if (!reopened.value) return ok('not_failed')
  return ok((await enqueueOutboxDispatch({ publicId })) ? 'queued' : 'waiting')
}

/**
 * Reabre todos os eventos FAILED e deixa o ciclo de recuperação enviá-los aos poucos,
 * no ritmo que o provedor aguenta, em vez de enfileirar uma rajada.
 */
export async function retryAllFailedOutboxEvents(
  outboxRepository: IOutboxRepository,
): Promise<Result<number, AppError>> {
  let total = 0

  for (;;) {
    const failed = await outboxRepository.findFailed(PAGE_SIZE)
    if (isErr(failed)) return failed

    const reopened = await reopenPage(outboxRepository, failed.value)
    if (isErr(reopened)) return reopened
    // Nothing left, or someone else is reopening them too.
    if (reopened.value === 0) return ok(total)
    total += reopened.value
  }
}

async function reopenPage(
  outboxRepository: IOutboxRepository,
  events: IOutboxEvent[],
): Promise<Result<number, AppError>> {
  let count = 0
  for (const { publicId } of events) {
    const reopened = await outboxRepository.retryFailed(publicId)
    if (isErr(reopened)) return reopened
    if (reopened.value) count += 1
  }
  return ok(count)
}

export async function purgeFailedOutboxEvents(
  outboxRepository: IOutboxRepository,
  cutoff: Date,
): Promise<Result<number, AppError>> {
  let total = 0

  for (;;) {
    const batch = await outboxRepository.deleteFailedOlderThan(cutoff, OUTBOX_CONSTANTS.RETENTION.BATCH_SIZE)
    if (isErr(batch)) return batch
    total += batch.value.deleted
    if (!batch.value.hasMore) return ok(total)
  }
}
