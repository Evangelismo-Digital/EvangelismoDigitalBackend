/**
 * Regression — a cleanup that failed was recorded as done.
 *
 * What broke: the lock helper and the batch loops of the outbox and analytics
 * cleanups logged a database failure and returned normally. BullMQ took that as
 * success, so the job was never retried, `outbox_cron_failures_total` never moved
 * and neither MaintenancePhaseExhausted nor MaintenancePhaseRetrying could fire:
 * old personal data could pile up with nobody being told.
 *
 * Defect: MAINTENANCE-01 (found reading the cleanup jobs, 2026-12-26).
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { err } from '@common/utils/result'
import { prisma } from '@infra/database/prisma'
import { getRegistry } from '@infra/metrics'
import { PrismaAnalyticsRepository } from '@modules/analytics/repositories/prisma-analytics.repository'
import { startMaintenanceHarness } from '../../../testing/maintenance-harness'

vi.hoisted(() => {
  process.env.METRICS_ENABLED = 'true'
})

const { outbox, run, stop, emptyQueues } = startMaintenanceHarness()
const databaseIsDown = async () => err(new DatabaseQueryError(new Error('connection refused')))

async function failures(phase: string, outcome: string): Promise<number> {
  const metric = await getRegistry()?.getSingleMetric('outbox_cron_failures_total')?.get()
  return metric?.values.find(({ labels }) => labels.phase === phase && labels.outcome === outcome)?.value ?? 0
}

afterEach(async () => {
  vi.restoreAllMocks()
  await emptyQueues()
})

afterAll(async () => {
  await stop()
  await prisma.$disconnect()
})

describe('a cleanup whose database call fails', () => {
  it.each([
    ['expired events', QUEUE.JOBS.FIVE_MIN_SWEEP, 'five_min_sweep', () => vi.spyOn(outbox, 'deleteExpired')],
    ['waiting events', QUEUE.JOBS.FIVE_MIN_SWEEP, 'five_min_pending', () => vi.spyOn(outbox, 'findPending')],
    ['stuck events', QUEUE.JOBS.MIDNIGHT_SCAN, 'midnight_recovery', () => vi.spyOn(outbox, 'findStuck')],
    ['old events', QUEUE.JOBS.RETENTION_PURGE, 'retention_purge', () => vi.spyOn(outbox, 'deleteOlderThan')],
    [
      'failed events',
      QUEUE.JOBS.FAILED_JOBS_CLEANUP,
      'failed_jobs_cleanup',
      () => vi.spyOn(outbox, 'deleteFailedOlderThan'),
    ],
    [
      'analytics',
      QUEUE.JOBS.ANALYTICS_RETENTION,
      'analytics_retention',
      () => vi.spyOn(PrismaAnalyticsRepository.prototype, 'purgeSessionsOlderThan'),
    ],
  ])('%s: is tried 3 times and then reported as exhausted', async (_title, job, phase, spy) => {
    const before = { retrying: await failures(phase, 'retrying'), exhausted: await failures(phase, 'exhausted') }
    ;(spy() as unknown as { mockImplementation: (fake: typeof databaseIsDown) => void }).mockImplementation(
      databaseIsDown,
    )

    expect(await run(job)).toBe(3)

    expect(await failures(phase, 'retrying')).toBe(before.retrying + 2)
    expect(await failures(phase, 'exhausted')).toBe(before.exhausted + 1)
  })

  it('does not count as finished, so the overdue alert still sees it', async () => {
    const lastSuccess = async () =>
      (await getRegistry()?.getSingleMetric('maintenance_phase_last_success_timestamp_seconds')?.get())?.values.find(
        ({ labels }) => labels.phase === 'failed_jobs_cleanup',
      )?.value
    const before = await lastSuccess()
    vi.spyOn(outbox, 'deleteFailedOlderThan').mockImplementation(databaseIsDown)

    await run(QUEUE.JOBS.FAILED_JOBS_CLEANUP)

    expect(before).toBeGreaterThan(0)
    expect(await lastSuccess()).toBe(before)
  })

  it('recovers on the next try without being reported as exhausted', async () => {
    const before = await failures('retention_purge', 'exhausted')
    vi.spyOn(outbox, 'deleteOlderThan').mockImplementationOnce(databaseIsDown)

    expect(await run(QUEUE.JOBS.RETENTION_PURGE)).toBe(2)
    expect(await failures('retention_purge', 'exhausted')).toBe(before)
  })

  // Counterweight: a healthy cleanup runs once and reports nothing.
  it('is not what a healthy cleanup looks like', async () => {
    const before = await failures('retention_purge', 'retrying')

    expect(await run(QUEUE.JOBS.RETENTION_PURGE)).toBe(1)
    expect(await failures('retention_purge', 'retrying')).toBe(before)
  })
})
