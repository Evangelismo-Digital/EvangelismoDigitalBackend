import { Result } from '@common/utils/result'
import { OutboxEventInput } from '@infra/outbox/interfaces/outbox-event-input'
import { AppError } from '@common/errors/app-error'

export enum IOutboxEventStatus {
  PENDING = 'PENDING',
  SENDING = 'SENDING',
  FAILED = 'FAILED',
}

export type IOutBoxEventInputData = { status: IOutboxEventStatus } & OutboxEventInput

export interface IOutboxEvent {
  id: number
  publicId: string
  type: string
  status: IOutboxEventStatus
  payload: unknown
  attempts: number
  dispatchVersion?: number
  occurredAt: Date
  sendingAt: Date | undefined
  nextAttemptAt?: Date
  failedAt?: Date
  expiresAt: Date | undefined
  lastErrorCode?: string
  pendingRecipients: string[]
  permanentRecipientKeys?: string[]
}

export interface OutboxClaimFilter {
  readonly publicId: string
  readonly fromStatus: IOutboxEventStatus
  readonly expectedVersion?: number
  readonly stuckBefore?: Date
  readonly maxAttempts?: number
  readonly now?: Date
  readonly allowFutureAttempt?: boolean
}

export interface OutboxRevertToPendingParams {
  readonly publicId: string
  readonly expectedVersion: number
  readonly nextAttemptAt: Date | null
  readonly lastErrorCode?: string
  readonly decrementAttempt?: boolean
  readonly pendingRecipients?: string[]
  readonly permanentRecipientKeys?: string[]
}

export interface OutboxTerminalFailParams {
  readonly publicId: string
  readonly expectedVersion?: number
  readonly fromStatus?: IOutboxEventStatus
  readonly lastErrorCode: string
  readonly failedAt?: Date
  readonly pendingRecipients?: string[]
  readonly permanentRecipientKeys?: string[]
}

export interface OutboxRecipientProgressParams {
  readonly publicId: string
  readonly expectedVersion: number
  readonly pendingRecipients: string[]
  readonly permanentRecipientKeys?: string[]
}

export interface OutboxPendingDueQuery {
  readonly now: Date
  readonly occurredBefore?: Date
  readonly limit: number
  readonly afterId?: number
  readonly onlyExpiring?: boolean
}

export interface OutboxStuckCursorQuery {
  readonly stuckBefore: Date
  readonly limit: number
  readonly afterId?: number
  readonly onlyExpiring?: boolean
}

export interface OutboxBacklogMetrics {
  readonly oldestPendingOccurredAt: Date | null
  readonly oldestDueAt: Date | null
  readonly stuckSendingCount: number
}

export interface IOutboxRepository {
  create(data: IOutBoxEventInputData): Promise<Result<IOutboxEvent, AppError>>
  findPending(limit: number): Promise<Result<IOutboxEvent[], AppError>>
  findPendingDue?(query: OutboxPendingDueQuery): Promise<Result<IOutboxEvent[], AppError>>
  findStuck(stuckBefore: Date, limit: number): Promise<Result<IOutboxEvent[], AppError>>
  findStuckCursor?(query: OutboxStuckCursorQuery): Promise<Result<IOutboxEvent[], AppError>>
  findFailed(limit: number): Promise<Result<IOutboxEvent[], AppError>>
  findByPublicId(publicId: string): Promise<Result<IOutboxEvent | null, AppError>>
  retryFailed(publicId: string): Promise<Result<boolean, AppError>>
  claim(filter: OutboxClaimFilter): Promise<Result<boolean, AppError>>
  revertSendingToPending?(params: OutboxRevertToPendingParams): Promise<Result<boolean, AppError>>
  markTerminalFailed?(params: OutboxTerminalFailParams): Promise<Result<boolean, AppError>>
  deleteByVersion?(publicId: string, expectedVersion: number): Promise<Result<boolean, AppError>>
  updateRecipientProgress?(params: OutboxRecipientProgressParams): Promise<Result<boolean, AppError>>
  updateStatus(publicId: string, status: IOutboxEventStatus): Promise<Result<void, AppError>>
  updatePendingRecipients(publicId: string, pendingRecipients: string[]): Promise<Result<void, AppError>>
  delete(publicId: string): Promise<Result<void, AppError>>
  deleteExpired(now: Date, batchSize: number): Promise<Result<number, AppError>>
  deleteFailedOlderThan(cutoff: Date, batchSize: number): Promise<Result<number, AppError>>
  deleteOlderThan(
    cutoff: Date,
    batchSize: number,
  ): Promise<Result<{ deleted: number; byStatus: Partial<Record<IOutboxEventStatus, number>> }, AppError>>
  countValidOlderThan?(cutoff: Date): Promise<Result<{ pending: number; sending: number }, AppError>>
  getBacklogMetrics?(now: Date, stuckThresholdMs: number): Promise<Result<OutboxBacklogMetrics, AppError>>
}
