import { beforeEach, describe, expect, it, vi } from 'vitest'

const { maintenanceRun } = vi.hoisted(() => ({ maintenanceRun: { upsert: vi.fn(), findMany: vi.fn() } }))
vi.mock('@infra/database/prisma', () => ({ prisma: { maintenanceRun } }))

import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { PrismaMaintenanceRunRepository } from './maintenance-run.repository'

const AT = new Date('2026-12-31T06:00:01Z')
const runs = new PrismaMaintenanceRunRepository()

beforeEach(() => {
  vi.resetAllMocks()
})

describe('PrismaMaintenanceRunRepository', () => {
  it('keeps one date per cleanup, the last one', async () => {
    expect(await runs.recordCompletion('retention_purge', AT)).toEqual({ success: true, value: undefined })

    expect(maintenanceRun.upsert).toHaveBeenCalledExactlyOnceWith({
      where: { phase: 'retention_purge' },
      create: { phase: 'retention_purge', lastCompletedAt: AT },
      update: { lastCompletedAt: AT },
    })
  })

  it('answers the date of each cleanup that ever finished', async () => {
    maintenanceRun.findMany.mockResolvedValue([{ phase: 'retention_purge', lastCompletedAt: AT }])

    expect(await runs.lastCompletions()).toEqual({ success: true, value: new Map([['retention_purge', AT]]) })
  })

  it('answers the failure of the database, on both', async () => {
    maintenanceRun.upsert.mockRejectedValue(new Error('db down'))
    maintenanceRun.findMany.mockRejectedValue(new Error('db down'))

    expect(await runs.recordCompletion('retention_purge', AT)).toMatchObject({
      success: false,
      error: expect.any(DatabaseQueryError) as unknown,
    })
    expect(await runs.lastCompletions()).toMatchObject({
      success: false,
      error: expect.any(DatabaseQueryError) as unknown,
    })
  })
})
