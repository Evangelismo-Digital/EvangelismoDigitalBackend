import type { Queue } from 'bullmq'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.METRICS_ENABLED = 'true'
})
const { logger } = vi.hoisted(() => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@infra/logger', () => ({ logger }))
vi.mock('@infra/outbox/queue/maintenance-queue', () => ({ getMaintenanceQueue: vi.fn() }))

import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { err, ok } from '@common/utils/result'
import type { IMaintenanceJobData } from '@infra/outbox/interfaces/maintenance-job-data.interface'
import { metricValue } from '../../../testing/metric-value'
import { catchUpMissedCleanups } from './maintenance-catch-up'
import type { MaintenanceDeps } from './maintenance-worker'

const add = vi.fn()
const queue = { add } as unknown as Queue<IMaintenanceJobData>
const lastCompletions = vi.fn()
const deps = { runs: { lastCompletions }, marketing: {} } as unknown as MaintenanceDeps

const RETENTION = ['retention_purge', 'login_records_purge', 'reset_links_cleanup', 'marketing_erase_finished']
/** Every daily phase, each finished right after its hour on this day. */
const finishedOn = (day: string) =>
  new Map<string, Date>([
    ...RETENTION.map((phase) => [phase, new Date(`${day}T06:00:01Z`)] as const),
    ['analytics_retention', new Date(`${day}T07:00:01Z`)],
    ['failed_jobs_cleanup', new Date(`${day}T08:00:01Z`)],
  ])
const startAt = (now: string) => catchUpMissedCleanups(deps, queue, new Date(now))
const started = () => add.mock.calls.map(([name]) => name as string)

beforeEach(() => {
  vi.clearAllMocks()
})

describe('when a worker starts', () => {
  it('runs nothing when every cleanup finished at its last hour', async () => {
    lastCompletions.mockResolvedValue(ok(finishedOn('2026-12-31')))

    await startAt('2026-12-31T23:00:00Z')

    expect(started()).toEqual([])
  })

  it('does not take tomorrow for late: before the hour, yesterday is the last one', async () => {
    lastCompletions.mockResolvedValue(ok(finishedOn('2026-12-30')))

    await startAt('2026-12-31T05:59:59Z')

    expect(started()).toEqual([])
  })

  it('runs only the ones whose hour passed without it', async () => {
    lastCompletions.mockResolvedValue(ok(finishedOn('2026-12-30')))

    await startAt('2026-12-31T07:00:00Z')

    expect(started()).toEqual(['retention-purge', 'analytics-retention'])
  })

  it('runs a cleanup again when a single part of it did not finish', async () => {
    const runs = finishedOn('2026-12-31')
    runs.set('login_records_purge', new Date('2026-12-30T06:00:01Z'))
    lastCompletions.mockResolvedValue(ok(runs))

    await startAt('2026-12-31T12:00:00Z')

    expect(started()).toEqual(['retention-purge'])
  })

  it('uses the same job id in every worker, so it runs once', async () => {
    lastCompletions.mockResolvedValue(ok(new Map()))

    await startAt('2026-12-31T12:00:00Z')
    await startAt('2026-12-31T12:00:05Z')

    const ids = add.mock.calls.map(([, , options]) => (options as { jobId: string }).jobId)
    expect(new Set(ids).size).toBe(3)
    expect(ids).toHaveLength(6)
    // BullMQ refuses an id with a colon.
    for (const id of ids) expect(id).not.toContain(':')
  })

  it('puts the date of each last success back in the metrics, and 0 for a cleanup that never finished', async () => {
    const runs = finishedOn('2026-12-31')
    runs.delete('analytics_retention')
    lastCompletions.mockResolvedValue(ok(runs))

    await startAt('2026-12-31T12:00:00Z')

    const lastSuccess = (phase: string) => metricValue('maintenance_phase_last_success_timestamp_seconds', { phase })
    expect(await lastSuccess('login_records_purge')).toBe(Date.parse('2026-12-31T06:00:01Z') / 1_000)
    expect(await lastSuccess('analytics_retention')).toBe(0)
  })

  it('still starts when the database does not answer', async () => {
    lastCompletions.mockResolvedValue(err(new DatabaseQueryError(new Error('db down'))))

    await startAt('2026-12-31T12:00:00Z')

    expect(started()).toEqual([])
    expect(logger.error).toHaveBeenCalledOnce()
  })
})
