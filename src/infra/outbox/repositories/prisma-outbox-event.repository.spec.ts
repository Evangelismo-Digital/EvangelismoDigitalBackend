import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@infra/database/prisma', () => ({ prisma: {} }))

import { InfrastructureError } from '@common/errors/infrastructure-error'
import type { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import type { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import type { AppError } from '@common/errors/app-error'
import { fakePrismaTable } from '../../../testing/fake-prisma-table'
import { describeOutboxRepositoryContract } from './outbox-repository.contract'
import { IOutboxEventStatus } from './outbox-repository.interface'
import { PrismaOutboxRepository } from './prisma-outbox-event.repository'

class MappedError extends InfrastructureError {
  constructor(code: string, cause: unknown) {
    super({ code, message: code }, cause)
  }
}

const mapper = (code: string) =>
  ({ map: (cause: unknown) => new MappedError(code, cause) }) as unknown as PrismaErrorMapper<AppError>

const table = fakePrismaTable(
  () => ({
    publicId: randomUUID(),
    attempts: 0,
    dispatchVersion: 0,
    occurredAt: new Date(),
    sendingAt: null,
    nextAttemptAt: null,
    failedAt: null,
    expiresAt: null,
    lastErrorCode: null,
  }),
  'publicId',
)
const repository = new PrismaOutboxRepository(
  { client: { outboxEvent: table } } as unknown as DatabaseContext,
  mapper('DOMAIN'),
  mapper('INFRA'),
)

beforeEach(() => {
  vi.restoreAllMocks()
  table.clear()
})

describeOutboxRepositoryContract('Prisma', {
  create: () => repository,
  arrange: async (publicId, fields) => {
    await table.updateMany({ where: { publicId }, data: fields })
  },
})

describe('PrismaOutboxRepository', () => {
  it('does not erase an event that an operator reopened between the read and the delete', async () => {
    const failed = { status: 'FAILED', failedAt: new Date(0) }
    await table.create({ data: { ...failed, publicId: 'gone' } })
    await table.create({ data: { ...failed, publicId: 'reopened' } })
    const findMany = table.findMany
    vi.spyOn(table, 'findMany').mockImplementationOnce(async (query) => {
      const batch = await findMany(query)
      await repository.retryFailed('reopened')
      return batch
    })

    const erased = await repository.deleteFailedOlderThan(new Date(1), 2)

    // One row was spared, but the batch came full, so the cleanup must go on.
    expect(erased).toEqual({ success: true, value: { deleted: 1, hasMore: true } })
    expect(await table.count()).toBe(1)
  })

  it('answers a failure of the database on every operation, with the right kind of error', async () => {
    const down = () => Promise.reject(new Error('connection refused'))
    for (const operation of [
      'create',
      'findUnique',
      'findMany',
      'updateMany',
      'deleteMany',
      'count',
      'aggregate',
    ] as const) {
      vi.spyOn(table, operation).mockImplementation(down)
    }
    const now = new Date()
    const claim = { publicId: 'a', expectedVersion: 0, lastErrorCode: 'x' }
    const { PENDING } = IOutboxEventStatus

    const saved = await repository.create({
      status: PENDING,
      type: 'FormVisitorEmailRequested',
      payload: { name: 'M', email: 'm@example.com', decisaoPorCristo: false },
    })
    expect(saved).toMatchObject({ success: false, error: { body: { code: 'DOMAIN' } } })

    const others = await Promise.all([
      repository.findByPublicId('a'),
      repository.findPendingDue({ now, limit: 1 }),
      repository.findStuck({ stuckBefore: now, limit: 1 }),
      repository.findFailed(1),
      repository.claim({ publicId: 'a', fromStatus: PENDING, expectedVersion: 0, maxAttempts: 5, now }),
      repository.revertSendingToPending({ ...claim, nextAttemptAt: null }),
      repository.markTerminalFailed({ ...claim, fromStatus: PENDING, failedAt: now }),
      repository.retryFailed('a'),
      repository.deleteByVersion('a', 0),
      repository.delete('a'),
      repository.deleteExpired(now, 1),
      repository.deleteFailedOlderThan(now, 1),
      repository.countValidOlderThan(now),
      repository.getBacklogMetrics(now, 1),
    ])
    for (const answer of others) expect(answer).toMatchObject({ success: false, error: { body: { code: 'INFRA' } } })
  })
})
