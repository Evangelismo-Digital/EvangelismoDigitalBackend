import { randomUUID } from 'node:crypto'
import {
  IOutboxRepository,
  IOutboxEvent,
  IOutBoxEventInputData,
  IOutboxEventStatus,
  OutboxBacklogMetrics,
  OutboxClaimFilter,
  OutboxPendingDueQuery,
  OutboxRecipientProgressParams,
  OutboxRevertToPendingParams,
  OutboxStuckCursorQuery,
  OutboxTerminalFailParams,
} from '@infra/outbox/repositories/outbox-repository.interface'
import { Result, ok, err } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { InfrastructureError } from '@common/errors/infrastructure-error'

class InMemoryOutboxError extends InfrastructureError {
  constructor(message: string) {
    super({ code: 'IN_MEMORY_OUTBOX_ERROR', message })
  }
}

interface FailureInjection {
  create?: boolean
  findPending?: boolean
  findStuck?: boolean
  findFailed?: boolean
  findByPublicId?: boolean
  claim?: boolean
  retryFailed?: boolean
  updateStatus?: boolean
  updatePendingRecipients?: boolean
  delete?: boolean
  deleteExpired?: boolean
  deleteOlderThan?: boolean
  deleteFailedOlderThan?: boolean
  revertSendingToPending?: boolean
  markTerminalFailed?: boolean
  deleteByVersion?: boolean
  updateRecipientProgress?: boolean
}

function isNotExpired(event: IOutboxEvent, now: Date): boolean {
  return event.expiresAt === undefined || event.expiresAt.getTime() > now.getTime()
}

function isPendingDue(event: IOutboxEvent, now: Date): boolean {
  return event.nextAttemptAt === undefined || event.nextAttemptAt.getTime() <= now.getTime()
}

function matchesPendingClaimTiming(event: IOutboxEvent, filter: OutboxClaimFilter, now: Date): boolean {
  if (filter.fromStatus !== IOutboxEventStatus.PENDING || filter.allowFutureAttempt || !filter.now) return true
  return isPendingDue(event, now)
}

function matchesStuckClaimTiming(event: IOutboxEvent, stuckBefore: Date | undefined): boolean {
  if (stuckBefore === undefined) return true
  return event.sendingAt !== undefined && event.sendingAt.getTime() <= stuckBefore.getTime()
}

function matchesExpiryAndAttempts(event: IOutboxEvent, filter: OutboxClaimFilter, now: Date): boolean {
  if (filter.now && !isNotExpired(event, now)) return false
  return filter.maxAttempts === undefined || event.attempts < filter.maxAttempts
}

function matchesClaimTiming(event: IOutboxEvent, filter: OutboxClaimFilter): boolean {
  const now = filter.now ?? new Date()
  if (!matchesExpiryAndAttempts(event, filter, now)) return false
  return matchesPendingClaimTiming(event, filter, now) && matchesStuckClaimTiming(event, filter.stuckBefore)
}

function applyRevertFields(event: IOutboxEvent, params: OutboxRevertToPendingParams): void {
  event.status = IOutboxEventStatus.PENDING
  event.sendingAt = undefined
  event.nextAttemptAt = params.nextAttemptAt ?? undefined
  if (params.lastErrorCode !== undefined) event.lastErrorCode = params.lastErrorCode
  if (params.decrementAttempt) event.attempts = Math.max(0, event.attempts - 1)
  applyOptionalRecipientUpdates(event, params.pendingRecipients, params.permanentRecipientKeys)
}

function applyOptionalRecipientUpdates(
  event: IOutboxEvent,
  pendingRecipients?: string[],
  permanentRecipientKeys?: string[],
): void {
  if (pendingRecipients !== undefined) event.pendingRecipients = pendingRecipients
  if (permanentRecipientKeys !== undefined) event.permanentRecipientKeys = permanentRecipientKeys
}

function matchesCursorAndExpiry(event: IOutboxEvent, afterId: number | undefined, onlyExpiring?: boolean): boolean {
  if (afterId !== undefined && event.id <= afterId) return false
  return !onlyExpiring || event.expiresAt !== undefined
}

function effectiveDueTime(event: IOutboxEvent): number {
  return Math.max(event.occurredAt.getTime(), event.nextAttemptAt?.getTime() ?? 0)
}

export class InMemoryOutboxRepository implements IOutboxRepository {
  public items: IOutboxEvent[] = []
  public shouldFailOn: FailureInjection = {}

  private nextId = 1

  async create(data: IOutBoxEventInputData): Promise<Result<IOutboxEvent, AppError>> {
    if (this.shouldFailOn.create) return err(new InMemoryOutboxError('Falha injetada em create'))

    const id = this.nextId++
    const event: IOutboxEvent = {
      id,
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
      expiresAt: data.expiresAt ?? undefined,
      lastErrorCode: undefined,
      pendingRecipients: [],
      permanentRecipientKeys: [],
    }
    this.items.push(event)
    return ok(event)
  }

  async findPending(limit: number): Promise<Result<IOutboxEvent[], AppError>> {
    if (this.shouldFailOn.findPending) return err(new InMemoryOutboxError('Falha injetada em findPending'))

    const pending = this.items
      .filter((e) => e.status === IOutboxEventStatus.PENDING)
      .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.id - b.id)
      .slice(0, limit)
    return ok(pending)
  }

  async findPendingDue(query: OutboxPendingDueQuery): Promise<Result<IOutboxEvent[], AppError>> {
    if (this.shouldFailOn.findPending) return err(new InMemoryOutboxError('Falha injetada em findPending'))

    const results = this.items
      .filter((e) => this.matchesPendingDue(e, query))
      .sort((a, b) => a.id - b.id)
      .slice(0, query.limit)
    return ok(results)
  }

  async findStuck(stuckBefore: Date, limit: number): Promise<Result<IOutboxEvent[], AppError>> {
    if (this.shouldFailOn.findStuck) return err(new InMemoryOutboxError('Falha injetada em findStuck'))

    const stuck = this.items
      .filter(
        (e) =>
          e.status === IOutboxEventStatus.SENDING &&
          e.sendingAt !== undefined &&
          e.sendingAt.getTime() <= stuckBefore.getTime(),
      )
      .sort((a, b) => (a.sendingAt?.getTime() ?? 0) - (b.sendingAt?.getTime() ?? 0) || a.id - b.id)
      .slice(0, limit)
    return ok(stuck)
  }

  async findStuckCursor(query: OutboxStuckCursorQuery): Promise<Result<IOutboxEvent[], AppError>> {
    if (this.shouldFailOn.findStuck) return err(new InMemoryOutboxError('Falha injetada em findStuck'))

    const stuck = this.items
      .filter((e) => this.matchesStuckCursor(e, query))
      .sort((a, b) => a.id - b.id)
      .slice(0, query.limit)
    return ok(stuck)
  }

  async findFailed(limit: number): Promise<Result<IOutboxEvent[], AppError>> {
    if (this.shouldFailOn.findFailed) return err(new InMemoryOutboxError('Falha injetada em findFailed'))

    const failed = this.items
      .filter((e) => e.status === IOutboxEventStatus.FAILED)
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
      .slice(0, limit)
    return ok(failed)
  }

  async retryFailed(publicId: string): Promise<Result<boolean, AppError>> {
    if (this.shouldFailOn.retryFailed) return err(new InMemoryOutboxError('Falha injetada em retryFailed'))

    const event = this.items.find((e) => e.publicId === publicId)
    if (event?.status !== IOutboxEventStatus.FAILED) return ok(false)

    event.status = IOutboxEventStatus.PENDING
    event.sendingAt = undefined
    event.nextAttemptAt = undefined
    event.failedAt = undefined
    event.lastErrorCode = undefined
    event.attempts = 0
    event.dispatchVersion = (event.dispatchVersion ?? 0) + 1
    return ok(true)
  }

  async findByPublicId(publicId: string): Promise<Result<IOutboxEvent | null, AppError>> {
    if (this.shouldFailOn.findByPublicId) return err(new InMemoryOutboxError('Falha injetada em findByPublicId'))
    return ok(this.items.find((e) => e.publicId === publicId) ?? null)
  }

  async claim(filter: OutboxClaimFilter): Promise<Result<boolean, AppError>> {
    if (this.shouldFailOn.claim) return err(new InMemoryOutboxError('Falha injetada em claim'))

    const event = this.items.find((e) => e.publicId === filter.publicId)
    if (!this.canClaim(event, filter)) return ok(false)

    event.status = IOutboxEventStatus.SENDING
    event.sendingAt = filter.now ?? new Date()
    event.nextAttemptAt = undefined
    event.attempts += 1
    event.dispatchVersion = (event.dispatchVersion ?? 0) + 1
    return ok(true)
  }

  async revertSendingToPending(params: OutboxRevertToPendingParams): Promise<Result<boolean, AppError>> {
    if (this.shouldFailOn.revertSendingToPending || this.shouldFailOn.updateStatus) {
      return err(new InMemoryOutboxError('Falha injetada em revertSendingToPending'))
    }
    const event = this.findMatchingSendingVersion(params.publicId, params.expectedVersion)
    if (!event) return ok(false)

    applyRevertFields(event, params)
    return ok(true)
  }

  async markTerminalFailed(params: OutboxTerminalFailParams): Promise<Result<boolean, AppError>> {
    if (this.shouldFailOn.markTerminalFailed || this.shouldFailOn.updateStatus) {
      return err(new InMemoryOutboxError('Falha injetada em markTerminalFailed'))
    }
    const event = this.items.find((e) => this.matchesTerminalFilter(e, params))
    if (!event) return ok(false)

    event.status = IOutboxEventStatus.FAILED
    event.sendingAt = undefined
    event.nextAttemptAt = undefined
    event.failedAt = params.failedAt ?? new Date()
    event.lastErrorCode = params.lastErrorCode
    applyOptionalRecipientUpdates(event, params.pendingRecipients, params.permanentRecipientKeys)
    return ok(true)
  }

  async deleteByVersion(publicId: string, expectedVersion: number): Promise<Result<boolean, AppError>> {
    if (this.shouldFailOn.deleteByVersion) return err(new InMemoryOutboxError('Falha injetada em deleteByVersion'))
    const event = this.findMatchingSendingVersion(publicId, expectedVersion)
    if (!event) return ok(false)

    this.items = this.items.filter((e) => e.publicId !== publicId)
    return ok(true)
  }

  async updateRecipientProgress(params: OutboxRecipientProgressParams): Promise<Result<boolean, AppError>> {
    if (this.shouldFailOn.updateRecipientProgress) {
      return err(new InMemoryOutboxError('Falha injetada em updateRecipientProgress'))
    }
    const event = this.findMatchingSendingVersion(params.publicId, params.expectedVersion)
    if (!event) return ok(false)

    event.pendingRecipients = params.pendingRecipients
    if (params.permanentRecipientKeys !== undefined) event.permanentRecipientKeys = params.permanentRecipientKeys
    return ok(true)
  }

  async updateStatus(publicId: string, status: IOutboxEventStatus): Promise<Result<void, AppError>> {
    if (this.shouldFailOn.updateStatus) return err(new InMemoryOutboxError('Falha injetada em updateStatus'))

    const event = this.items.find((e) => e.publicId === publicId)
    if (!event) return err(new InMemoryOutboxError('Evento não encontrado para atualização de status'))

    event.status = status
    if (status === IOutboxEventStatus.SENDING) {
      event.sendingAt = new Date()
      event.attempts += 1
    } else {
      event.sendingAt = undefined
      if (status === IOutboxEventStatus.FAILED && !event.failedAt) event.failedAt = new Date()
    }
    return ok(undefined)
  }

  async updatePendingRecipients(publicId: string, pendingRecipients: string[]): Promise<Result<void, AppError>> {
    if (this.shouldFailOn.updatePendingRecipients) {
      return err(new InMemoryOutboxError('Falha injetada em updatePendingRecipients'))
    }
    const event = this.items.find((e) => e.publicId === publicId)
    if (!event) return err(new InMemoryOutboxError('Evento não encontrado para atualização de destinatários pendentes'))

    event.pendingRecipients = pendingRecipients
    return ok(undefined)
  }

  async delete(publicId: string): Promise<Result<void, AppError>> {
    if (this.shouldFailOn.delete) return err(new InMemoryOutboxError('Falha injetada em delete'))
    this.items = this.items.filter((e) => e.publicId !== publicId)
    return ok(undefined)
  }

  async deleteExpired(now: Date, batchSize: number): Promise<Result<number, AppError>> {
    if (this.shouldFailOn.deleteExpired) return err(new InMemoryOutboxError('Falha injetada em deleteExpired'))

    const batch = this.items
      .filter((e) => e.expiresAt !== undefined && e.expiresAt.getTime() <= now.getTime())
      .sort((a, b) => (a.expiresAt?.getTime() ?? 0) - (b.expiresAt?.getTime() ?? 0) || a.id - b.id)
      .slice(0, batchSize)

    const batchIds = new Set(batch.map((e) => e.id))
    this.items = this.items.filter((e) => !batchIds.has(e.id))
    return ok(batch.length)
  }

  async deleteOlderThan(
    cutoff: Date,
    batchSize: number,
  ): Promise<Result<{ deleted: number; byStatus: Partial<Record<IOutboxEventStatus, number>> }, AppError>> {
    if (this.shouldFailOn.deleteOlderThan) return err(new InMemoryOutboxError('Falha injetada em deleteOlderThan'))

    const batch = this.items
      .filter((e) => e.occurredAt.getTime() < cutoff.getTime())
      .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
      .slice(0, batchSize)

    const byStatus: Partial<Record<IOutboxEventStatus, number>> = {}
    for (const event of batch) byStatus[event.status] = (byStatus[event.status] ?? 0) + 1

    const batchIds = new Set(batch.map((e) => e.id))
    this.items = this.items.filter((e) => !batchIds.has(e.id))
    return ok({ deleted: batch.length, byStatus })
  }

  async deleteFailedOlderThan(cutoff: Date, batchSize: number): Promise<Result<number, AppError>> {
    if (this.shouldFailOn.deleteFailedOlderThan) {
      return err(new InMemoryOutboxError('Falha injetada em deleteFailedOlderThan'))
    }

    const batch = this.items
      .filter((e) => {
        if (e.status !== IOutboxEventStatus.FAILED) return false
        const failedAt = e.failedAt ?? e.occurredAt
        return failedAt.getTime() <= cutoff.getTime()
      })
      .sort((a, b) => (a.failedAt ?? a.occurredAt).getTime() - (b.failedAt ?? b.occurredAt).getTime() || a.id - b.id)
      .slice(0, batchSize)

    const batchIds = new Set(batch.map((e) => e.id))
    this.items = this.items.filter((e) => !batchIds.has(e.id))
    return ok(batch.length)
  }

  async countValidOlderThan(cutoff: Date): Promise<Result<{ pending: number; sending: number }, AppError>> {
    const oldValid = this.items.filter((e) => e.occurredAt.getTime() < cutoff.getTime())
    return ok({
      pending: oldValid.filter((e) => e.status === IOutboxEventStatus.PENDING).length,
      sending: oldValid.filter((e) => e.status === IOutboxEventStatus.SENDING).length,
    })
  }

  async getBacklogMetrics(now: Date, stuckThresholdMs: number): Promise<Result<OutboxBacklogMetrics, AppError>> {
    const validPending = this.items.filter((e) => e.status === IOutboxEventStatus.PENDING && isNotExpired(e, now))
    const duePending = validPending.filter((e) => isPendingDue(e, now))
    const stuckBefore = now.getTime() - stuckThresholdMs
    const stuckCount = this.items.filter(
      (e) =>
        e.status === IOutboxEventStatus.SENDING &&
        isNotExpired(e, now) &&
        e.sendingAt !== undefined &&
        e.sendingAt.getTime() <= stuckBefore,
    ).length

    const oldestPending = validPending.reduce<Date | null>(
      (min, e) => (!min || e.occurredAt < min ? e.occurredAt : min),
      null,
    )
    const oldestDue = duePending.reduce<Date | null>((min, e) => {
      const candidate = new Date(effectiveDueTime(e))
      return !min || candidate < min ? candidate : min
    }, null)

    return ok({ oldestPendingOccurredAt: oldestPending, oldestDueAt: oldestDue, stuckSendingCount: stuckCount })
  }

  private canClaim(event: IOutboxEvent | undefined, filter: OutboxClaimFilter): event is IOutboxEvent {
    if (event?.status !== filter.fromStatus) return false
    if (filter.expectedVersion !== undefined && (event.dispatchVersion ?? 0) !== filter.expectedVersion) return false
    return matchesClaimTiming(event, filter)
  }

  private findMatchingSendingVersion(publicId: string, expectedVersion: number): IOutboxEvent | undefined {
    return this.items.find(
      (e) =>
        e.publicId === publicId &&
        e.status === IOutboxEventStatus.SENDING &&
        (e.dispatchVersion ?? 0) === expectedVersion,
    )
  }

  private matchesTerminalFilter(event: IOutboxEvent, params: OutboxTerminalFailParams): boolean {
    const versionMatches =
      params.expectedVersion === undefined || (event.dispatchVersion ?? 0) === params.expectedVersion
    const statusMatches = params.fromStatus === undefined || event.status === params.fromStatus
    return event.publicId === params.publicId && versionMatches && statusMatches
  }

  private matchesPendingDue(event: IOutboxEvent, query: OutboxPendingDueQuery): boolean {
    if (event.status !== IOutboxEventStatus.PENDING) return false
    if (!matchesCursorAndExpiry(event, query.afterId, query.onlyExpiring)) return false
    if (query.occurredBefore && event.occurredAt.getTime() > query.occurredBefore.getTime()) return false
    return isNotExpired(event, query.now) && isPendingDue(event, query.now)
  }

  private matchesStuckCursor(event: IOutboxEvent, query: OutboxStuckCursorQuery): boolean {
    if (event.status !== IOutboxEventStatus.SENDING) return false
    if (!matchesCursorAndExpiry(event, query.afterId, query.onlyExpiring)) return false
    return matchesStuckClaimTiming(event, query.stuckBefore)
  }
}
