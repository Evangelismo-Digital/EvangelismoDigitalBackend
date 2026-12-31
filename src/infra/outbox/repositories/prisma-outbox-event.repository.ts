import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { Prisma } from '@prisma/client'
import { err, ok, Result } from '@common/utils/result'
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
import { AppError } from '@common/errors/app-error'

interface RawOutboxRow {
  id: number
  publicId: string
  type: string
  status: string
  payload: unknown
  attempts: number
  dispatchVersion?: number
  occurredAt: Date
  sendingAt: Date | null
  nextAttemptAt?: Date | null
  failedAt?: Date | null
  expiresAt: Date | null
  lastErrorCode?: string | null
  pendingRecipients: string[]
  permanentRecipientKeys?: string[]
}

function buildNotExpiredAndDueClauses(now: Date, includeDue: boolean): Prisma.OutboxEventWhereInput[] {
  const clauses: Prisma.OutboxEventWhereInput[] = [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }]
  if (includeDue) {
    clauses.push({ OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] })
  }
  return clauses
}

function buildOptionalClaimFilters(filter: OutboxClaimFilter): Prisma.OutboxEventWhereInput {
  const extra: Prisma.OutboxEventWhereInput = {}
  if (filter.expectedVersion !== undefined) extra.dispatchVersion = filter.expectedVersion
  if (filter.stuckBefore) extra.sendingAt = { lte: filter.stuckBefore }
  if (filter.maxAttempts !== undefined) extra.attempts = { lt: filter.maxAttempts }
  return extra
}

function buildClaimWhere(filter: OutboxClaimFilter): Prisma.OutboxEventWhereInput {
  const includeDue = filter.fromStatus === IOutboxEventStatus.PENDING && !filter.allowFutureAttempt
  const andClauses = filter.now ? buildNotExpiredAndDueClauses(filter.now, includeDue) : []

  return {
    publicId: filter.publicId,
    status: filter.fromStatus,
    ...buildOptionalClaimFilters(filter),
    ...(andClauses.length > 0 ? { AND: andClauses } : {}),
  }
}

function buildTerminalFailWhere(params: OutboxTerminalFailParams): Prisma.OutboxEventWhereInput {
  const where: Prisma.OutboxEventWhereInput = { publicId: params.publicId }
  if (params.expectedVersion !== undefined) where.dispatchVersion = params.expectedVersion
  if (params.fromStatus !== undefined) where.status = params.fromStatus
  return where
}

function buildTerminalFailData(params: OutboxTerminalFailParams): Prisma.OutboxEventUpdateManyMutationInput {
  const data: Prisma.OutboxEventUpdateManyMutationInput = {
    status: IOutboxEventStatus.FAILED,
    sendingAt: null,
    nextAttemptAt: null,
    failedAt: params.failedAt ?? new Date(),
    lastErrorCode: params.lastErrorCode,
  }
  if (params.pendingRecipients !== undefined) data.pendingRecipients = params.pendingRecipients
  if (params.permanentRecipientKeys !== undefined) data.permanentRecipientKeys = params.permanentRecipientKeys
  return data
}

function resolveOldestDueDate(row: { occurredAt: Date; nextAttemptAt: Date | null } | null): Date | null {
  if (!row) return null
  return new Date(Math.max(row.occurredAt.getTime(), row.nextAttemptAt?.getTime() ?? 0))
}

function mapOptionalDates(raw: RawOutboxRow) {
  return {
    sendingAt: raw.sendingAt ?? undefined,
    nextAttemptAt: raw.nextAttemptAt ?? undefined,
    failedAt: raw.failedAt ?? undefined,
    expiresAt: raw.expiresAt ?? undefined,
  }
}

function mapOptionalOutboxFields(raw: RawOutboxRow) {
  return {
    ...mapOptionalDates(raw),
    dispatchVersion: raw.dispatchVersion ?? 0,
    lastErrorCode: raw.lastErrorCode ?? undefined,
    permanentRecipientKeys: raw.permanentRecipientKeys ?? [],
  }
}

export class PrismaOutboxRepository implements IOutboxRepository {
  constructor(
    private readonly dbContext: DatabaseContext,
    private readonly domainErrorMapper: PrismaErrorMapper<AppError>,
    private readonly infraErrorMapper: PrismaErrorMapper<AppError>,
  ) {}

  async create(data: IOutBoxEventInputData): Promise<Result<IOutboxEvent, AppError>> {
    try {
      const outboxEvent = await this.dbContext.client.outboxEvent.create({
        data: {
          type: data.type,
          status: data.status,
          payload: data.payload,
          expiresAt: data.expiresAt ?? null,
        },
      })
      return ok(this.toEntity(outboxEvent))
    } catch (error) {
      return err(this.domainErrorMapper.map(error))
    }
  }

  async findPending(limit: number): Promise<Result<IOutboxEvent[], AppError>> {
    try {
      const events = await this.dbContext.client.outboxEvent.findMany({
        where: { status: IOutboxEventStatus.PENDING },
        orderBy: { occurredAt: 'asc' },
        take: limit,
      })
      return ok(events.map((e) => this.toEntity(e)))
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async findPendingDue(query: OutboxPendingDueQuery): Promise<Result<IOutboxEvent[], AppError>> {
    try {
      const events = await this.dbContext.client.outboxEvent.findMany({
        where: {
          status: IOutboxEventStatus.PENDING,
          ...(query.afterId !== undefined ? { id: { gt: query.afterId } } : {}),
          ...(query.occurredBefore ? { occurredAt: { lte: query.occurredBefore } } : {}),
          ...(query.onlyExpiring ? { expiresAt: { not: null } } : {}),
          AND: buildNotExpiredAndDueClauses(query.now, true),
        },
        orderBy: [{ id: 'asc' }],
        take: query.limit,
      })
      return ok(events.map((e) => this.toEntity(e)))
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async findStuck(stuckBefore: Date, limit: number): Promise<Result<IOutboxEvent[], AppError>> {
    try {
      const events = await this.dbContext.client.outboxEvent.findMany({
        where: { status: IOutboxEventStatus.SENDING, sendingAt: { lte: stuckBefore } },
        orderBy: { sendingAt: 'asc' },
        take: limit,
      })
      return ok(events.map((e) => this.toEntity(e)))
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async findStuckCursor(query: OutboxStuckCursorQuery): Promise<Result<IOutboxEvent[], AppError>> {
    try {
      const events = await this.dbContext.client.outboxEvent.findMany({
        where: {
          status: IOutboxEventStatus.SENDING,
          sendingAt: { lte: query.stuckBefore },
          ...(query.afterId !== undefined ? { id: { gt: query.afterId } } : {}),
          ...(query.onlyExpiring ? { expiresAt: { not: null } } : {}),
        },
        orderBy: [{ id: 'asc' }],
        take: query.limit,
      })
      return ok(events.map((e) => this.toEntity(e)))
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async findFailed(limit: number): Promise<Result<IOutboxEvent[], AppError>> {
    try {
      const events = await this.dbContext.client.outboxEvent.findMany({
        where: { status: IOutboxEventStatus.FAILED },
        orderBy: { occurredAt: 'desc' },
        take: limit,
      })
      return ok(events.map((e) => this.toEntity(e)))
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async retryFailed(publicId: string): Promise<Result<boolean, AppError>> {
    try {
      const result = await this.dbContext.client.outboxEvent.updateMany({
        where: { publicId, status: IOutboxEventStatus.FAILED },
        data: {
          status: IOutboxEventStatus.PENDING,
          sendingAt: null,
          nextAttemptAt: null,
          failedAt: null,
          lastErrorCode: null,
          attempts: 0,
          dispatchVersion: { increment: 1 },
        },
      })
      return ok(result.count === 1)
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async findByPublicId(publicId: string): Promise<Result<IOutboxEvent | null, AppError>> {
    try {
      const event = await this.dbContext.client.outboxEvent.findUnique({ where: { publicId } })
      return ok(event ? this.toEntity(event) : null)
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async claim(filter: OutboxClaimFilter): Promise<Result<boolean, AppError>> {
    try {
      const result = await this.dbContext.client.outboxEvent.updateMany({
        where: buildClaimWhere(filter),
        data: {
          status: IOutboxEventStatus.SENDING,
          sendingAt: filter.now ?? new Date(),
          nextAttemptAt: null,
          attempts: { increment: 1 },
          dispatchVersion: { increment: 1 },
        },
      })
      return ok(result.count === 1)
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async revertSendingToPending(params: OutboxRevertToPendingParams): Promise<Result<boolean, AppError>> {
    try {
      const result = await this.dbContext.client.outboxEvent.updateMany({
        where: {
          publicId: params.publicId,
          status: IOutboxEventStatus.SENDING,
          dispatchVersion: params.expectedVersion,
        },
        data: {
          status: IOutboxEventStatus.PENDING,
          sendingAt: null,
          nextAttemptAt: params.nextAttemptAt,
          ...(params.lastErrorCode !== undefined ? { lastErrorCode: params.lastErrorCode } : {}),
          ...(params.decrementAttempt ? { attempts: { decrement: 1 } } : {}),
          ...(params.pendingRecipients !== undefined ? { pendingRecipients: params.pendingRecipients } : {}),
          ...(params.permanentRecipientKeys !== undefined
            ? { permanentRecipientKeys: params.permanentRecipientKeys }
            : {}),
        },
      })
      return ok(result.count === 1)
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async markTerminalFailed(params: OutboxTerminalFailParams): Promise<Result<boolean, AppError>> {
    try {
      const result = await this.dbContext.client.outboxEvent.updateMany({
        where: buildTerminalFailWhere(params),
        data: buildTerminalFailData(params),
      })
      return ok(result.count === 1)
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async deleteByVersion(publicId: string, expectedVersion: number): Promise<Result<boolean, AppError>> {
    try {
      const result = await this.dbContext.client.outboxEvent.deleteMany({
        where: { publicId, status: IOutboxEventStatus.SENDING, dispatchVersion: expectedVersion },
      })
      return ok(result.count === 1)
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async updateRecipientProgress(params: OutboxRecipientProgressParams): Promise<Result<boolean, AppError>> {
    try {
      const result = await this.dbContext.client.outboxEvent.updateMany({
        where: {
          publicId: params.publicId,
          status: IOutboxEventStatus.SENDING,
          dispatchVersion: params.expectedVersion,
        },
        data: {
          pendingRecipients: params.pendingRecipients,
          ...(params.permanentRecipientKeys !== undefined
            ? { permanentRecipientKeys: params.permanentRecipientKeys }
            : {}),
        },
      })
      return ok(result.count === 1)
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async updateStatus(publicId: string, status: IOutboxEventStatus): Promise<Result<void, AppError>> {
    try {
      await this.dbContext.client.outboxEvent.update({
        where: { publicId },
        data: {
          status,
          ...(status === IOutboxEventStatus.SENDING
            ? { sendingAt: new Date(), attempts: { increment: 1 } }
            : { sendingAt: null, ...(status === IOutboxEventStatus.FAILED ? { failedAt: new Date() } : {}) }),
        },
      })
      return ok(undefined)
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async updatePendingRecipients(publicId: string, pendingRecipients: string[]): Promise<Result<void, AppError>> {
    try {
      await this.dbContext.client.outboxEvent.update({
        where: { publicId },
        data: { pendingRecipients },
      })
      return ok(undefined)
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async delete(publicId: string): Promise<Result<void, AppError>> {
    try {
      await this.dbContext.client.outboxEvent.delete({ where: { publicId } })
      return ok(undefined)
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        return ok(undefined)
      }
      return err(this.infraErrorMapper.map(error))
    }
  }

  async deleteExpired(now: Date, batchSize: number): Promise<Result<number, AppError>> {
    try {
      const batch = await this.dbContext.client.outboxEvent.findMany({
        where: { expiresAt: { lte: now } },
        select: { id: true },
        orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
        take: batchSize,
      })
      if (batch.length === 0) return ok(0)

      const result = await this.dbContext.client.outboxEvent.deleteMany({
        where: { id: { in: batch.map((e) => e.id) }, expiresAt: { lte: now } },
      })
      return ok(result.count)
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async deleteOlderThan(
    cutoff: Date,
    batchSize: number,
  ): Promise<Result<{ deleted: number; byStatus: Partial<Record<IOutboxEventStatus, number>> }, AppError>> {
    try {
      const batch = await this.dbContext.client.outboxEvent.findMany({
        where: { occurredAt: { lt: cutoff } },
        select: { id: true, status: true },
        orderBy: { occurredAt: 'asc' },
        take: batchSize,
      })
      if (batch.length === 0) return ok({ deleted: 0, byStatus: {} })

      const result = await this.dbContext.client.outboxEvent.deleteMany({
        where: { id: { in: batch.map((e) => e.id) } },
      })
      const byStatus: Partial<Record<IOutboxEventStatus, number>> = {}
      for (const event of batch) {
        const status = event.status as IOutboxEventStatus
        byStatus[status] = (byStatus[status] ?? 0) + 1
      }
      return ok({ deleted: result.count, byStatus })
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async deleteFailedOlderThan(cutoff: Date, batchSize: number): Promise<Result<number, AppError>> {
    try {
      const batch = await this.dbContext.client.outboxEvent.findMany({
        where: { status: IOutboxEventStatus.FAILED, failedAt: { lte: cutoff } },
        select: { id: true },
        orderBy: [{ failedAt: 'asc' }, { id: 'asc' }],
        take: batchSize,
      })
      if (batch.length === 0) return ok(0)

      // Re-aplica o predicado para que reabertura concorrente (FAILED -> PENDING) sobreviva ao DELETE
      const result = await this.dbContext.client.outboxEvent.deleteMany({
        where: { id: { in: batch.map((e) => e.id) }, status: IOutboxEventStatus.FAILED, failedAt: { lte: cutoff } },
      })
      return ok(result.count)
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async countValidOlderThan(cutoff: Date): Promise<Result<{ pending: number; sending: number }, AppError>> {
    try {
      const [pending, sending] = await Promise.all([
        this.dbContext.client.outboxEvent.count({
          where: { status: IOutboxEventStatus.PENDING, occurredAt: { lt: cutoff } },
        }),
        this.dbContext.client.outboxEvent.count({
          where: { status: IOutboxEventStatus.SENDING, occurredAt: { lt: cutoff } },
        }),
      ])
      return ok({ pending, sending })
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  async getBacklogMetrics(now: Date, stuckThresholdMs: number): Promise<Result<OutboxBacklogMetrics, AppError>> {
    try {
      const [oldestPending, oldestDue, stuckSendingCount] = await this.fetchBacklogSnapshots(now, stuckThresholdMs)
      return ok({
        oldestPendingOccurredAt: oldestPending?.occurredAt ?? null,
        oldestDueAt: resolveOldestDueDate(oldestDue),
        stuckSendingCount,
      })
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  private fetchBacklogSnapshots(now: Date, stuckThresholdMs: number) {
    const stuckBefore = new Date(now.getTime() - stuckThresholdMs)
    const notExpired = buildNotExpiredAndDueClauses(now, false)
    return Promise.all([
      this.dbContext.client.outboxEvent.findFirst({
        where: { status: IOutboxEventStatus.PENDING, AND: notExpired },
        orderBy: { occurredAt: 'asc' },
        select: { occurredAt: true },
      }),
      this.dbContext.client.outboxEvent.findFirst({
        where: { status: IOutboxEventStatus.PENDING, AND: buildNotExpiredAndDueClauses(now, true) },
        orderBy: [{ nextAttemptAt: 'asc' }, { occurredAt: 'asc' }],
        select: { occurredAt: true, nextAttemptAt: true },
      }),
      this.dbContext.client.outboxEvent.count({
        where: { status: IOutboxEventStatus.SENDING, sendingAt: { lte: stuckBefore }, AND: notExpired },
      }),
    ])
  }

  private toEntity(raw: RawOutboxRow): IOutboxEvent {
    return {
      id: raw.id,
      publicId: raw.publicId,
      type: raw.type,
      status: raw.status as IOutboxEventStatus,
      payload: raw.payload,
      attempts: raw.attempts,
      occurredAt: raw.occurredAt,
      pendingRecipients: raw.pendingRecipients,
      ...mapOptionalOutboxFields(raw),
    }
  }
}
