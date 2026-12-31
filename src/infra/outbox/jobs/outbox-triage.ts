import { IOutboxRepository, IOutboxEvent } from '@infra/outbox/repositories/outbox-repository.interface'
import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { Result, ok, isErr } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { enqueueOutboxDispatch } from '@infra/outbox/queue/outbox-dispatch-queue'

export interface FailedEventSummary {
  id: number
  publicId: string
  type: string
  status: string
  attempts: number
  occurredAt: Date
  failedAt?: Date
  lastErrorCode?: string
  pendingRecipients: string[]
  permanentRecipientKeys: string[]
}

function toSummary(event: IOutboxEvent): FailedEventSummary {
  return {
    id: event.id,
    publicId: event.publicId,
    type: event.type,
    status: event.status,
    attempts: event.attempts,
    occurredAt: event.occurredAt,
    failedAt: event.failedAt,
    lastErrorCode: event.lastErrorCode,
    pendingRecipients: event.pendingRecipients,
    permanentRecipientKeys: event.permanentRecipientKeys ?? [],
  }
}

export async function listFailedOutboxEvents(
  outboxRepository: IOutboxRepository,
  limit = 50,
): Promise<Result<FailedEventSummary[], AppError>> {
  const result = await outboxRepository.findFailed(limit)
  if (isErr(result)) return result
  return ok(result.value.map(toSummary))
}

async function enqueueReopenedEvent(
  outboxRepository: IOutboxRepository,
  publicId: string,
): Promise<Result<boolean, AppError>> {
  const eventResult = await outboxRepository.findByPublicId(publicId)
  if (isErr(eventResult)) return eventResult
  if (eventResult.value) void enqueueOutboxDispatch(eventResult.value)
  return ok(true)
}

export async function retryFailedOutboxEvent(
  outboxRepository: IOutboxRepository,
  publicId: string,
  options: { enqueueImmediately?: boolean } = { enqueueImmediately: true },
): Promise<Result<boolean, AppError>> {
  const retryResult = await outboxRepository.retryFailed(publicId)
  if (isErr(retryResult) || !retryResult.value) return retryResult
  if (options.enqueueImmediately === false) return ok(true)
  return enqueueReopenedEvent(outboxRepository, publicId)
}

/**
 * Reabertura em massa: move FAILED -> PENDING (com dispatchVersion++) e deixa
 * a fila dedicada de recuperação (30s + pacing 1.5s + backpressure) drenar
 * de forma controlada, sem enfileirar uma rajada imediata em loop.
 */
export async function retryAllFailedOutboxEvents(
  outboxRepository: IOutboxRepository,
  limit = 50,
): Promise<Result<number, AppError>> {
  const failedResult = await outboxRepository.findFailed(limit)
  if (isErr(failedResult)) return failedResult

  let retriedCount = 0
  for (const event of failedResult.value) {
    const retried = await retryFailedOutboxEvent(outboxRepository, event.publicId, { enqueueImmediately: false })
    if (isErr(retried)) return retried
    if (retried.value) retriedCount += 1
  }

  return ok(retriedCount)
}

export async function purgeFailedOutboxEvents(
  outboxRepository: IOutboxRepository,
  cutoff: Date,
  batchSize = OUTBOX_CONSTANTS.RETENTION.BATCH_SIZE,
): Promise<Result<number, AppError>> {
  return outboxRepository.deleteFailedOlderThan(cutoff, batchSize)
}
