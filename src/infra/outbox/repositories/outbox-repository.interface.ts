import { Result } from '@common/utils/result'
import { OutboxEventInput } from '@infra/outbox/interfaces/outbox-event-input'
import { AppError } from '@common/errors/app-error'

export enum IOutboxEventStatus {
  PENDING = 'PENDING',
  SENDING = 'SENDING',
  FAILED = 'FAILED',
}

export type IOutBoxEventInputData = { status: IOutboxEventStatus } & OutboxEventInput

/** One e-mail to be sent. */
export interface IOutboxEvent {
  id: number
  publicId: string
  type: string
  status: IOutboxEventStatus
  payload: unknown
  attempts: number
  /** Grows at every claim: whoever holds an older one can no longer change the event. */
  dispatchVersion: number
  occurredAt: Date
  sendingAt?: Date
  nextAttemptAt?: Date
  failedAt?: Date
  expiresAt?: Date
  lastErrorCode?: string
}

export interface OutboxClaimFilter {
  readonly publicId: string
  readonly fromStatus: IOutboxEventStatus
  readonly expectedVersion: number
  readonly maxAttempts: number
  readonly now: Date
  /** Only for an event already in SENDING: since when it must have been there. */
  readonly stuckBefore?: Date
}

export interface OutboxRevertToPendingParams {
  readonly publicId: string
  readonly expectedVersion: number
  /** `null` = it may go at once. */
  readonly nextAttemptAt: Date | null
  readonly lastErrorCode: string
  /** The e-mail was never tried (paused channel), so the cycle does not count. */
  readonly refundAttempt?: boolean
}

export interface OutboxTerminalFailParams {
  readonly publicId: string
  readonly fromStatus: IOutboxEventStatus
  readonly expectedVersion: number
  readonly lastErrorCode: string
  readonly failedAt: Date
}

interface OutboxPageQuery {
  readonly limit: number
  readonly afterId?: number
  readonly onlyExpiring?: boolean
}

export interface OutboxPendingDueQuery extends OutboxPageQuery {
  readonly now: Date
  readonly occurredBefore?: Date
}

export interface OutboxStuckQuery extends OutboxPageQuery {
  readonly stuckBefore: Date
}

export interface OutboxBacklogMetrics {
  readonly oldestPendingOccurredAt: Date | null
  readonly oldestDueAt: Date | null
  readonly stuckSendingCount: number
}

/** `hasMore`: the batch came full, so another one is needed, however many rows it erased. */
export interface OutboxBatchDeletion {
  readonly deleted: number
  readonly hasMore: boolean
}

/** Every write that answers a boolean says whether the event was still the caller's to change. */
export interface IOutboxRepository {
  create(data: IOutBoxEventInputData): Promise<Result<IOutboxEvent, AppError>>
  findByPublicId(publicId: string): Promise<Result<IOutboxEvent | null, AppError>>
  findPendingDue(query: OutboxPendingDueQuery): Promise<Result<IOutboxEvent[], AppError>>
  findStuck(query: OutboxStuckQuery): Promise<Result<IOutboxEvent[], AppError>>
  findFailed(limit: number): Promise<Result<IOutboxEvent[], AppError>>
  claim(filter: OutboxClaimFilter): Promise<Result<boolean, AppError>>
  revertSendingToPending(params: OutboxRevertToPendingParams): Promise<Result<boolean, AppError>>
  markTerminalFailed(params: OutboxTerminalFailParams): Promise<Result<boolean, AppError>>
  retryFailed(publicId: string): Promise<Result<boolean, AppError>>
  deleteByVersion(publicId: string, expectedVersion: number): Promise<Result<boolean, AppError>>
  delete(publicId: string): Promise<Result<void, AppError>>
  deleteExpired(now: Date, batchSize: number): Promise<Result<OutboxBatchDeletion, AppError>>
  deleteFailedOlderThan(cutoff: Date, batchSize: number): Promise<Result<OutboxBatchDeletion, AppError>>
  countValidOlderThan(cutoff: Date): Promise<Result<{ pending: number; sending: number }, AppError>>
  getBacklogMetrics(now: Date, stuckThresholdMs: number): Promise<Result<OutboxBacklogMetrics, AppError>>
}
