import { randomUUID } from 'node:crypto'
import {
  IOutboxRepository,
  IOutboxEvent,
  IOutBoxEventInputData,
  IOutboxEventStatus,
  OutboxBacklogMetrics,
  OutboxBatchDeletion,
  OutboxClaimFilter,
  OutboxPendingDueQuery,
  OutboxRevertToPendingParams,
  OutboxStuckQuery,
  OutboxTerminalFailParams,
} from '@infra/outbox/repositories/outbox-repository.interface'
import { Result, ok, err } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { InfrastructureError } from '@common/errors/infrastructure-error'

class InMemoryOutboxError extends InfrastructureError {
  constructor(operation: string) {
    super({ code: 'IN_MEMORY_OUTBOX_ERROR', message: `Falha injetada em ${operation}` })
  }
}

const isNotExpired = (event: IOutboxEvent, now: Date) => !event.expiresAt || event.expiresAt > now
const isDue = (event: IOutboxEvent, now: Date) => !event.nextAttemptAt || event.nextAttemptAt <= now
const isSendingSince = (event: IOutboxEvent, limit: Date | undefined) =>
  event.sendingAt !== undefined && limit !== undefined && event.sendingAt <= limit

function isInPage(event: IOutboxEvent, query: { afterId?: number; onlyExpiring?: boolean }): boolean {
  return event.id > (query.afterId ?? 0) && (!query.onlyExpiring || event.expiresAt !== undefined)
}

function isClaimable(event: IOutboxEvent, filter: OutboxClaimFilter): boolean {
  if (event.status !== filter.fromStatus || event.dispatchVersion !== filter.expectedVersion) return false
  if (event.attempts >= filter.maxAttempts || !isNotExpired(event, filter.now)) return false
  return event.status === IOutboxEventStatus.PENDING
    ? isDue(event, filter.now)
    : isSendingSince(event, filter.stuckBefore)
}

function oldest(dates: Date[]): Date | null {
  return dates.length === 0 ? null : new Date(Math.min(...dates.map((date) => date.getTime())))
}

/** Answers copies, like a database: what a caller holds never changes behind its back. */
export class InMemoryOutboxRepository implements IOutboxRepository {
  public items: IOutboxEvent[] = []
  /** Operations that answer a database failure. */
  public shouldFailOn: Partial<Record<keyof IOutboxRepository, boolean>> = {}

  private nextId = 1

  async create(data: IOutBoxEventInputData): Promise<Result<IOutboxEvent, AppError>> {
    return this.run('create', () => {
      const event: IOutboxEvent = {
        id: this.nextId++,
        publicId: randomUUID(),
        type: data.type,
        status: data.status,
        payload: data.payload,
        attempts: 0,
        dispatchVersion: 0,
        occurredAt: new Date(),
        sendingAt: undefined,
        nextAttemptAt: undefined,
        failedAt: undefined,
        expiresAt: data.expiresAt,
        lastErrorCode: undefined,
      }
      this.items.push(event)
      return { ...event }
    })
  }

  async findByPublicId(publicId: string): Promise<Result<IOutboxEvent | null, AppError>> {
    return this.run('findByPublicId', () => {
      const event = this.items.find((item) => item.publicId === publicId)
      return event ? { ...event } : null
    })
  }

  async findPendingDue(query: OutboxPendingDueQuery): Promise<Result<IOutboxEvent[], AppError>> {
    return this.run('findPendingDue', () =>
      this.page(query, (event) => {
        if (event.status !== IOutboxEventStatus.PENDING) return false
        if (query.occurredBefore && event.occurredAt > query.occurredBefore) return false
        return isNotExpired(event, query.now) && isDue(event, query.now)
      }),
    )
  }

  async findStuck(query: OutboxStuckQuery): Promise<Result<IOutboxEvent[], AppError>> {
    return this.run('findStuck', () =>
      this.page(
        query,
        (event) => event.status === IOutboxEventStatus.SENDING && isSendingSince(event, query.stuckBefore),
      ),
    )
  }

  async findFailed(limit: number): Promise<Result<IOutboxEvent[], AppError>> {
    return this.run('findFailed', () =>
      this.items
        .filter((event) => event.status === IOutboxEventStatus.FAILED)
        .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
        .slice(0, limit)
        .map((event) => ({ ...event })),
    )
  }

  async claim(filter: OutboxClaimFilter): Promise<Result<boolean, AppError>> {
    return this.update(
      'claim',
      (event) => event.publicId === filter.publicId && isClaimable(event, filter),
      (event) => ({
        status: IOutboxEventStatus.SENDING,
        sendingAt: filter.now,
        nextAttemptAt: undefined,
        attempts: event.attempts + 1,
        dispatchVersion: event.dispatchVersion + 1,
      }),
    )
  }

  async revertSendingToPending(params: OutboxRevertToPendingParams): Promise<Result<boolean, AppError>> {
    return this.update(
      'revertSendingToPending',
      (event) => this.isHeld(event, params.publicId, IOutboxEventStatus.SENDING, params.expectedVersion),
      (event) => ({
        status: IOutboxEventStatus.PENDING,
        sendingAt: undefined,
        nextAttemptAt: params.nextAttemptAt ?? undefined,
        lastErrorCode: params.lastErrorCode,
        attempts: event.attempts - (params.refundAttempt ? 1 : 0),
      }),
    )
  }

  async markTerminalFailed(params: OutboxTerminalFailParams): Promise<Result<boolean, AppError>> {
    return this.update(
      'markTerminalFailed',
      (event) => this.isHeld(event, params.publicId, params.fromStatus, params.expectedVersion),
      () => ({
        status: IOutboxEventStatus.FAILED,
        sendingAt: undefined,
        nextAttemptAt: undefined,
        failedAt: params.failedAt,
        lastErrorCode: params.lastErrorCode,
      }),
    )
  }

  async retryFailed(publicId: string): Promise<Result<boolean, AppError>> {
    return this.update(
      'retryFailed',
      (event) => event.publicId === publicId && event.status === IOutboxEventStatus.FAILED,
      (event) => ({
        status: IOutboxEventStatus.PENDING,
        sendingAt: undefined,
        nextAttemptAt: undefined,
        failedAt: undefined,
        lastErrorCode: undefined,
        attempts: 0,
        dispatchVersion: event.dispatchVersion + 1,
      }),
    )
  }

  async deleteByVersion(publicId: string, expectedVersion: number): Promise<Result<boolean, AppError>> {
    return this.run(
      'deleteByVersion',
      () =>
        this.erase((event) => this.isHeld(event, publicId, IOutboxEventStatus.SENDING, expectedVersion)).deleted === 1,
    )
  }

  async delete(publicId: string): Promise<Result<void, AppError>> {
    return this.run('delete', () => {
      this.erase((event) => event.publicId === publicId)
    })
  }

  async deleteExpired(now: Date, batchSize: number): Promise<Result<OutboxBatchDeletion, AppError>> {
    return this.run('deleteExpired', () => this.erase((event) => !isNotExpired(event, now), batchSize))
  }

  async deleteFailedOlderThan(cutoff: Date, batchSize: number): Promise<Result<OutboxBatchDeletion, AppError>> {
    return this.run('deleteFailedOlderThan', () =>
      this.erase(
        (event) => event.status === IOutboxEventStatus.FAILED && (event.failedAt ?? event.occurredAt) <= cutoff,
        batchSize,
      ),
    )
  }

  async countValidOlderThan(cutoff: Date): Promise<Result<{ pending: number; sending: number }, AppError>> {
    const count = (status: IOutboxEventStatus) =>
      this.items.filter((event) => event.status === status && event.occurredAt < cutoff).length

    return this.run('countValidOlderThan', () => ({
      pending: count(IOutboxEventStatus.PENDING),
      sending: count(IOutboxEventStatus.SENDING),
    }))
  }

  async getBacklogMetrics(now: Date, stuckThresholdMs: number): Promise<Result<OutboxBacklogMetrics, AppError>> {
    return this.run('getBacklogMetrics', () => {
      const valid = this.items.filter((event) => isNotExpired(event, now))
      const pending = valid.filter((event) => event.status === IOutboxEventStatus.PENDING)
      const stuckBefore = new Date(now.getTime() - stuckThresholdMs)
      return {
        oldestPendingOccurredAt: oldest(pending.map((event) => event.occurredAt)),
        oldestDueAt: oldest(
          pending.filter((event) => isDue(event, now)).map((event) => event.nextAttemptAt ?? event.occurredAt),
        ),
        stuckSendingCount: valid.filter(
          (event) => event.status === IOutboxEventStatus.SENDING && isSendingSince(event, stuckBefore),
        ).length,
      }
    })
  }

  private run<T>(operation: keyof IOutboxRepository, query: () => T): Promise<Result<T, AppError>> {
    return Promise.resolve(this.shouldFailOn[operation] ? err(new InMemoryOutboxError(operation)) : ok(query()))
  }

  private page(
    query: { limit: number; afterId?: number; onlyExpiring?: boolean },
    matches: (event: IOutboxEvent) => boolean,
  ): IOutboxEvent[] {
    return this.items
      .filter((event) => isInPage(event, query) && matches(event))
      .slice(0, query.limit)
      .map((event) => ({ ...event }))
  }

  private update(
    operation: keyof IOutboxRepository,
    matches: (event: IOutboxEvent) => boolean,
    change: (event: IOutboxEvent) => Partial<IOutboxEvent>,
  ): Promise<Result<boolean, AppError>> {
    return this.run(operation, () => {
      const event = this.items.find(matches)
      if (!event) return false
      Object.assign(event, change(event))
      return true
    })
  }

  private erase(matches: (event: IOutboxEvent) => boolean, limit = 1): OutboxBatchDeletion {
    const batch = this.items.filter(matches).slice(0, limit)
    this.items = this.items.filter((event) => !batch.includes(event))
    return { deleted: batch.length, hasMore: batch.length === limit }
  }

  private isHeld(event: IOutboxEvent, publicId: string, status: IOutboxEventStatus, version: number): boolean {
    return event.publicId === publicId && event.status === status && event.dispatchVersion === version
  }
}
