import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { OutboxEvent, Prisma } from '@prisma/client'
import { err, ok, Result } from '@common/utils/result'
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
import { AppError } from '@common/errors/app-error'

type Where = Prisma.OutboxEventWhereInput

const notExpired = (now: Date): Where => ({ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] })
const due = (now: Date): Where => ({ OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] })

function pageFilter({ afterId, onlyExpiring }: { afterId?: number; onlyExpiring?: boolean }): Where {
  return {
    ...(afterId === undefined ? {} : { id: { gt: afterId } }),
    ...(onlyExpiring ? { expiresAt: { not: null } } : {}),
  }
}

function claimFilter(filter: OutboxClaimFilter): Where {
  const timing =
    filter.fromStatus === IOutboxEventStatus.PENDING ? due(filter.now) : { sendingAt: { lte: filter.stuckBefore } }
  return {
    publicId: filter.publicId,
    status: filter.fromStatus,
    dispatchVersion: filter.expectedVersion,
    attempts: { lt: filter.maxAttempts },
    AND: [notExpired(filter.now), timing],
  }
}

/** Failures from before `failed_at` existed have no date: those go by the day of the event. */
function failedBefore(cutoff: Date): Where {
  return {
    status: IOutboxEventStatus.FAILED,
    OR: [{ failedAt: { lte: cutoff } }, { failedAt: null, occurredAt: { lte: cutoff } }],
  }
}

function earliest(...dates: (Date | null)[]): Date | null {
  const times = dates.filter((date) => date !== null).map((date) => date.getTime())
  return times.length === 0 ? null : new Date(Math.min(...times))
}

function toEntity(raw: OutboxEvent): IOutboxEvent {
  return {
    id: raw.id,
    publicId: raw.publicId,
    type: raw.type,
    status: raw.status as IOutboxEventStatus,
    payload: raw.payload,
    attempts: raw.attempts,
    dispatchVersion: raw.dispatchVersion,
    occurredAt: raw.occurredAt,
    lastErrorCode: raw.lastErrorCode ?? undefined,
    ...toEntityDates(raw),
  }
}

function toEntityDates(raw: OutboxEvent) {
  return {
    sendingAt: raw.sendingAt ?? undefined,
    nextAttemptAt: raw.nextAttemptAt ?? undefined,
    failedAt: raw.failedAt ?? undefined,
    expiresAt: raw.expiresAt ?? undefined,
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
      const outboxEvent = await this.events.create({
        data: { type: data.type, status: data.status, payload: data.payload, expiresAt: data.expiresAt ?? null },
      })
      return ok(toEntity(outboxEvent))
    } catch (error) {
      return err(this.domainErrorMapper.map(error))
    }
  }

  async findByPublicId(publicId: string): Promise<Result<IOutboxEvent | null, AppError>> {
    return this.run(async () => {
      const event = await this.events.findUnique({ where: { publicId } })
      return event && toEntity(event)
    })
  }

  async findPendingDue(query: OutboxPendingDueQuery): Promise<Result<IOutboxEvent[], AppError>> {
    return this.findPage(query.limit, {
      status: IOutboxEventStatus.PENDING,
      occurredAt: { lte: query.occurredBefore },
      ...pageFilter(query),
      AND: [notExpired(query.now), due(query.now)],
    })
  }

  async findStuck(query: OutboxStuckQuery): Promise<Result<IOutboxEvent[], AppError>> {
    return this.findPage(query.limit, {
      status: IOutboxEventStatus.SENDING,
      sendingAt: { lte: query.stuckBefore },
      ...pageFilter(query),
    })
  }

  async findFailed(limit: number): Promise<Result<IOutboxEvent[], AppError>> {
    return this.run(async () => {
      const failed = await this.events.findMany({
        where: { status: IOutboxEventStatus.FAILED },
        orderBy: { occurredAt: 'desc' },
        take: limit,
      })
      return failed.map(toEntity)
    })
  }

  async claim(filter: OutboxClaimFilter): Promise<Result<boolean, AppError>> {
    return this.updateOne(claimFilter(filter), {
      status: IOutboxEventStatus.SENDING,
      sendingAt: filter.now,
      nextAttemptAt: null,
      attempts: { increment: 1 },
      dispatchVersion: { increment: 1 },
    })
  }

  async revertSendingToPending(params: OutboxRevertToPendingParams): Promise<Result<boolean, AppError>> {
    return this.updateOne(
      { publicId: params.publicId, status: IOutboxEventStatus.SENDING, dispatchVersion: params.expectedVersion },
      {
        status: IOutboxEventStatus.PENDING,
        sendingAt: null,
        nextAttemptAt: params.nextAttemptAt,
        lastErrorCode: params.lastErrorCode,
        ...(params.refundAttempt ? { attempts: { decrement: 1 } } : {}),
      },
    )
  }

  async markTerminalFailed(params: OutboxTerminalFailParams): Promise<Result<boolean, AppError>> {
    return this.updateOne(
      { publicId: params.publicId, status: params.fromStatus, dispatchVersion: params.expectedVersion },
      {
        status: IOutboxEventStatus.FAILED,
        sendingAt: null,
        nextAttemptAt: null,
        failedAt: params.failedAt,
        lastErrorCode: params.lastErrorCode,
      },
    )
  }

  async retryFailed(publicId: string): Promise<Result<boolean, AppError>> {
    return this.updateOne(
      { publicId, status: IOutboxEventStatus.FAILED },
      {
        status: IOutboxEventStatus.PENDING,
        sendingAt: null,
        nextAttemptAt: null,
        failedAt: null,
        lastErrorCode: null,
        attempts: 0,
        dispatchVersion: { increment: 1 },
      },
    )
  }

  async deleteByVersion(publicId: string, expectedVersion: number): Promise<Result<boolean, AppError>> {
    return this.run(async () => {
      const { count } = await this.events.deleteMany({
        where: { publicId, status: IOutboxEventStatus.SENDING, dispatchVersion: expectedVersion },
      })
      return count === 1
    })
  }

  async delete(publicId: string): Promise<Result<void, AppError>> {
    return this.run(async () => {
      await this.events.deleteMany({ where: { publicId } })
    })
  }

  async deleteExpired(now: Date, batchSize: number): Promise<Result<OutboxBatchDeletion, AppError>> {
    return this.deleteBatch({ expiresAt: { lte: now } }, batchSize)
  }

  async deleteFailedOlderThan(cutoff: Date, batchSize: number): Promise<Result<OutboxBatchDeletion, AppError>> {
    return this.deleteBatch(failedBefore(cutoff), batchSize)
  }

  async countValidOlderThan(cutoff: Date): Promise<Result<{ pending: number; sending: number }, AppError>> {
    const count = (status: IOutboxEventStatus) => this.events.count({ where: { status, occurredAt: { lt: cutoff } } })

    return this.run(async () => {
      const [pending, sending] = await Promise.all([
        count(IOutboxEventStatus.PENDING),
        count(IOutboxEventStatus.SENDING),
      ])
      return { pending, sending }
    })
  }

  async getBacklogMetrics(now: Date, stuckThresholdMs: number): Promise<Result<OutboxBacklogMetrics, AppError>> {
    const pending = { status: IOutboxEventStatus.PENDING, AND: notExpired(now) }
    const stuckBefore = new Date(now.getTime() - stuckThresholdMs)

    return this.run(async () => {
      const [waiting, neverTried, triedBefore, stuckSendingCount] = await Promise.all([
        this.events.aggregate({ where: pending, _min: { occurredAt: true } }),
        this.events.aggregate({ where: { ...pending, nextAttemptAt: null }, _min: { occurredAt: true } }),
        this.events.aggregate({ where: { ...pending, nextAttemptAt: { lte: now } }, _min: { nextAttemptAt: true } }),
        this.events.count({
          where: { status: IOutboxEventStatus.SENDING, sendingAt: { lte: stuckBefore }, AND: notExpired(now) },
        }),
      ])
      return {
        oldestPendingOccurredAt: waiting._min.occurredAt,
        oldestDueAt: earliest(neverTried._min.occurredAt, triedBefore._min.nextAttemptAt),
        stuckSendingCount,
      }
    })
  }

  private get events() {
    return this.dbContext.client.outboxEvent
  }

  private async run<T>(query: () => Promise<T>): Promise<Result<T, AppError>> {
    try {
      return ok(await query())
    } catch (error) {
      return err(this.infraErrorMapper.map(error))
    }
  }

  private findPage(limit: number, where: Where): Promise<Result<IOutboxEvent[], AppError>> {
    return this.run(async () => {
      const page = await this.events.findMany({ where, orderBy: { id: 'asc' }, take: limit })
      return page.map(toEntity)
    })
  }

  private updateOne(where: Where, data: Prisma.OutboxEventUpdateManyMutationInput): Promise<Result<boolean, AppError>> {
    return this.run(async () => (await this.events.updateMany({ where, data })).count === 1)
  }

  private deleteBatch(where: Where, batchSize: number): Promise<Result<OutboxBatchDeletion, AppError>> {
    return this.run(async () => {
      const batch = await this.events.findMany({ where, select: { id: true }, orderBy: { id: 'asc' }, take: batchSize })
      if (batch.length === 0) return { deleted: 0, hasMore: false }

      // The filter again: an event an operator reopened in between must survive.
      const { count } = await this.events.deleteMany({ where: { ...where, id: { in: batch.map(({ id }) => id) } } })
      return { deleted: count, hasMore: batch.length === batchSize }
    })
  }
}
