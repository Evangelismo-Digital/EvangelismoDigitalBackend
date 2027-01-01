import { vi, describe, it, expect, beforeEach } from 'vitest'

vi.mock('@infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const mockAcquire = vi.fn()
const mockRenew = vi.fn()
const mockRelease = vi.fn()

vi.mock('@infra/distributed-lock/distributed-lock', () => ({
  DistributedLock: {
    acquire: (...args: unknown[]) => mockAcquire(...args),
    renew: (...args: unknown[]) => mockRenew(...args),
    release: (...args: unknown[]) => mockRelease(...args),
  },
}))

const mockCleanupBatchesInc = vi.fn()
const mockCleanupContinuationsInc = vi.fn()
const mockMaintenanceDeletedInc = vi.fn()
const mockExpiredInc = vi.fn()

vi.mock('@infra/metrics/outbox-metrics', () => ({
  collectMetricsOutboxCleanupBatches: { inc: (...args: unknown[]) => mockCleanupBatchesInc(...args) },
  collectMetricsOutboxCleanupContinuations: { inc: (...args: unknown[]) => mockCleanupContinuationsInc(...args) },
  collectMetricsOutboxEventsExpired: { inc: (...args: unknown[]) => mockExpiredInc(...args) },
  collectMetricsOutboxMaintenanceDeleted: { inc: (...args: unknown[]) => mockMaintenanceDeletedInc(...args) },
}))

import { OutboxMaintenance } from './outbox-maintenance'
import { IOutboxRepository } from '@infra/outbox/repositories/outbox-repository.interface'
import { LockLostError } from '@infra/distributed-lock/with-distributed-lock'
import { ok, err } from '@common/utils/result'
import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { OUTBOX_LOGS } from '@common/messages/constants/logs/outbox'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { logger } from '@infra/logger'
import { InfrastructureError } from '@common/errors/infrastructure-error'

class InfraTestError extends InfrastructureError {
  constructor() {
    super({ code: 'INFRA_TEST_ERROR', message: 'falha de infra injetada' })
  }
}

const batchOf = (deleted: number) => ({ deleted, hasMore: deleted === OUTBOX_CONSTANTS.RETENTION.BATCH_SIZE })

function makeRepository() {
  return {
    deleteExpired: vi.fn().mockResolvedValue(ok(batchOf(0))),
    deleteFailedOlderThan: vi.fn().mockResolvedValue(ok(batchOf(0))),
    countValidOlderThan: vi.fn().mockResolvedValue(ok({ pending: 0, sending: 0 })),
  }
}

describe('OutboxMaintenance (Seam 2B: incremental cleanup, budget, continuation & lock-loss safety)', () => {
  const BATCH = OUTBOX_CONSTANTS.RETENTION.BATCH_SIZE
  let repository: ReturnType<typeof makeRepository>
  let maintenance: OutboxMaintenance

  beforeEach(() => {
    vi.clearAllMocks()
    repository = makeRepository()
    maintenance = new OutboxMaintenance(repository as unknown as IOutboxRepository)

    mockAcquire.mockResolvedValue('lock-token')
    mockRenew.mockResolvedValue(true)
    mockRelease.mockResolvedValue(undefined)
  })

  describe('purgeOldEvents (audit-only, never deletes PENDING/SENDING)', () => {
    it('audits valid events older than 14 days without deleting them and logs warn when found', async () => {
      vi.useFakeTimers({ now: new Date('2026-12-30T06:00:00.000Z') })
      try {
        repository.countValidOlderThan.mockResolvedValueOnce(ok({ pending: 2, sending: 1 }))

        const result = await maintenance.purgeOldEvents()

        expect(repository.countValidOlderThan).toHaveBeenCalledExactlyOnceWith(new Date('2026-12-16T06:00:00.000Z'))
        expect(result).toEqual({ acquired: true, completed: true, deleted: 0, batches: 0, continued: false })
        expect(logger.warn).toHaveBeenCalledWith(
          { pending: 2, sending: 1, days: OUTBOX_CONSTANTS.RETENTION.DAYS },
          OUTBOX_LOGS.RETENTION_PURGED_NON_TERMINAL,
        )
        expect(mockRelease).toHaveBeenCalledOnce()
      } finally {
        vi.useRealTimers()
      }
    })

    it('logs warn when only sending rows are old and stays silent when both pending and sending are zero', async () => {
      repository.countValidOlderThan.mockResolvedValueOnce(ok({ pending: 0, sending: 2 }))
      await maintenance.purgeOldEvents()
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        { pending: 0, sending: 2, days: OUTBOX_CONSTANTS.RETENTION.DAYS },
        OUTBOX_LOGS.RETENTION_PURGED_NON_TERMINAL,
      )

      vi.mocked(logger.warn).mockClear()
      repository.countValidOlderThan.mockResolvedValueOnce(ok({ pending: 0, sending: 0 }))
      await maintenance.purgeOldEvents()
      expect(logger.warn).not.toHaveBeenCalled()
    })

    it('propagates errors from countValidOlderThan and releases the lock', async () => {
      const infraError = new InfraTestError()
      repository.countValidOlderThan.mockResolvedValueOnce(err(infraError))

      await expect(maintenance.purgeOldEvents()).rejects.toBe(infraError)
      expect(mockRelease).toHaveBeenCalledOnce()
    })

    it('returns acquired=false when lock is held by another pod', async () => {
      mockAcquire.mockResolvedValueOnce(null)

      const result = await maintenance.purgeOldEvents()

      expect(result).toEqual({ acquired: false, completed: false, deleted: 0, batches: 0, continued: false })
      expect(repository.countValidOlderThan).not.toHaveBeenCalled()
    })
  })

  describe('sweepExpiredEvents & purgeFailedEvents (T13: 500-row batches, jittered pause, budget & continuation)', () => {
    it('deletes in 500-row batches with jittered pause until partial batch finishes cleanly', async () => {
      repository.deleteFailedOlderThan.mockResolvedValueOnce(ok(batchOf(BATCH))).mockResolvedValueOnce(ok(batchOf(15)))
      const sleepFn = vi.fn().mockResolvedValue(undefined)
      const scheduleContinuation = vi.fn().mockResolvedValue(undefined)

      const result = await maintenance.purgeFailedEvents(new Date('2026-12-23T00:00:00.000Z'), {
        sleepFn,
        randomFn: () => 0.5,
        scheduleContinuation,
      })

      expect(result).toEqual({ acquired: true, completed: true, deleted: BATCH + 15, batches: 2, continued: false })
      expect(sleepFn).toHaveBeenCalledExactlyOnceWith(213)
      expect(scheduleContinuation).not.toHaveBeenCalled()
      expect(mockCleanupBatchesInc).toHaveBeenCalledTimes(2)
      expect(mockCleanupBatchesInc).toHaveBeenNthCalledWith(1, { operation: 'failed_purge' })
      expect(mockCleanupBatchesInc).toHaveBeenNthCalledWith(2, { operation: 'failed_purge' })
      expect(mockMaintenanceDeletedInc).toHaveBeenCalledTimes(2)
      expect(mockMaintenanceDeletedInc).toHaveBeenNthCalledWith(1, { operation: 'failed_purge' }, BATCH)
      expect(mockMaintenanceDeletedInc).toHaveBeenNthCalledWith(2, { operation: 'failed_purge' }, 15)
      expect(logger.info).toHaveBeenCalledExactlyOnceWith(
        { deleted: BATCH + 15, completed: true },
        OUTBOX_LOGS.FAILED_PURGED,
      )
      expect(mockRenew).toHaveBeenCalledTimes(2)
      expect(mockRelease).toHaveBeenCalledOnce()
    })

    it('uses FAILED_DAYS ago as default cutoff and stays silent on zero deletions', async () => {
      vi.useFakeTimers({ now: new Date('2026-12-30T08:00:00.000Z') })
      try {
        repository.deleteFailedOlderThan.mockResolvedValueOnce(ok(batchOf(0)))

        const result = await maintenance.purgeFailedEvents()

        expect(repository.deleteFailedOlderThan).toHaveBeenCalledExactlyOnceWith(
          new Date('2026-12-23T08:00:00.000Z'),
          BATCH,
        )
        expect(result).toEqual({ acquired: true, completed: true, deleted: 0, batches: 1, continued: false })
        expect(mockCleanupBatchesInc).toHaveBeenCalledExactlyOnceWith({ operation: 'failed_purge' })
        expect(mockMaintenanceDeletedInc).not.toHaveBeenCalled()
        expect(logger.info).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('returns non-acquired CleanupRunResult without running batches when lock is held', async () => {
      mockAcquire.mockResolvedValueOnce(null)
      const scheduleContinuation = vi.fn()

      const result = await maintenance.sweepExpiredEvents({ scheduleContinuation })

      expect(result).toEqual({ acquired: false, completed: false, deleted: 0, batches: 0, continued: false })
      expect(repository.deleteExpired).not.toHaveBeenCalled()
      expect(scheduleContinuation).not.toHaveBeenCalled()
      expect(logger.info).not.toHaveBeenCalled()
    })

    it('logs EXPIRY_SWEEP_DELETED with counts only when deleted > 0 and formats default roundId/continuation for expiry sweep', async () => {
      repository.deleteExpired.mockResolvedValueOnce(ok(batchOf(0)))
      await maintenance.sweepExpiredEvents()
      expect(logger.info).not.toHaveBeenCalled()
      expect(mockMaintenanceDeletedInc).not.toHaveBeenCalled()

      vi.clearAllMocks()
      mockAcquire.mockResolvedValue('lock-token')
      mockRenew.mockResolvedValue(true)
      mockRelease.mockResolvedValue(undefined)

      const cutoff = new Date('2026-12-30T12:34:56.789Z')
      repository.deleteExpired.mockResolvedValueOnce(ok(batchOf(BATCH)))
      const scheduleContinuation = vi.fn().mockResolvedValue(undefined)
      const perfSpy = vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValueOnce(61_000)

      try {
        const result = await maintenance.sweepExpiredEvents({
          cutoff,
          randomFn: () => 0,
          sleepFn: vi.fn().mockResolvedValue(undefined),
          scheduleContinuation,
        })

        expect(result).toEqual({ acquired: true, completed: false, deleted: BATCH, batches: 1, continued: true })
        expect(scheduleContinuation).toHaveBeenCalledExactlyOnceWith(
          QUEUE.JOBS.EXPIRY_SWEEP_CONTINUATION,
          'cleanup-expiry-20261230123456-1',
          { cutoffIso: '2026-12-30T12:34:56.789Z', roundId: '20261230123456', sequence: 1 },
          30_000,
        )
        expect(mockCleanupContinuationsInc).toHaveBeenCalledExactlyOnceWith({ operation: 'expiry_sweep' })
        expect(mockCleanupBatchesInc).toHaveBeenCalledExactlyOnceWith({ operation: 'expiry_sweep' })
        expect(mockMaintenanceDeletedInc).toHaveBeenCalledExactlyOnceWith({ operation: 'expiry_sweep' }, BATCH)
        expect(logger.info).toHaveBeenCalledExactlyOnceWith(
          { deleted: BATCH, completed: false },
          OUTBOX_LOGS.EXPIRY_SWEEP_DELETED,
        )
      } finally {
        perfSpy.mockRestore()
      }
    })

    it('uses real setTimeout default sleepFn when sleepFn option is omitted', async () => {
      vi.useFakeTimers()
      try {
        repository.deleteExpired.mockResolvedValueOnce(ok(batchOf(BATCH))).mockResolvedValueOnce(ok(batchOf(5)))

        const runPromise = maintenance.sweepExpiredEvents({
          pauseMs: 20,
          randomFn: () => 0,
          monotonicMs: () => 0,
        })

        await vi.advanceTimersByTimeAsync(10)
        expect(repository.deleteExpired).toHaveBeenCalledTimes(1)

        await vi.advanceTimersByTimeAsync(15)
        const result = await runPromise
        expect(repository.deleteExpired).toHaveBeenCalledTimes(2)
        expect(result).toEqual({ acquired: true, completed: true, deleted: BATCH + 5, batches: 2, continued: false })
      } finally {
        vi.useRealTimers()
      }
    })

    it('stops at exact budget boundary before next batch when pauseMs is 0, and continues when pauseMs is 0 within budget', async () => {
      // pauseMs = 0 within budget runs all batches without sleeping
      repository.deleteFailedOlderThan.mockResolvedValueOnce(ok(batchOf(BATCH))).mockResolvedValueOnce(ok(batchOf(10)))
      const sleepFn = vi.fn().mockResolvedValue(undefined)
      const scheduleContinuation = vi.fn().mockResolvedValue(undefined)

      const completed = await maintenance.purgeFailedEvents(new Date('2026-12-23T00:00:00.000Z'), {
        pauseMs: 0,
        budgetMs: 60_000,
        monotonicMs: () => 0,
        sleepFn,
        scheduleContinuation,
      })
      expect(completed).toEqual({ acquired: true, completed: true, deleted: BATCH + 10, batches: 2, continued: false })
      expect(sleepFn).not.toHaveBeenCalled()
      expect(scheduleContinuation).not.toHaveBeenCalled()

      // pauseMs = 0 hitting exact elapsed === budgetMs stops after batch 1 and increments sequence
      repository.deleteFailedOlderThan.mockReset().mockResolvedValueOnce(ok(batchOf(BATCH)))
      let tick = 0
      const exactBudget = await maintenance.purgeFailedEvents(new Date('2026-12-23T00:00:00.000Z'), {
        pauseMs: 0,
        budgetMs: 60_000,
        monotonicMs: () => {
          const val = tick
          tick += 60_000
          return val
        },
        randomFn: () => 0,
        sleepFn,
        scheduleContinuation,
        roundId: '20261230080000',
        sequence: 2,
      })
      expect(exactBudget).toEqual({ acquired: true, completed: false, deleted: BATCH, batches: 1, continued: true })
      expect(repository.deleteFailedOlderThan).toHaveBeenCalledTimes(1)
      expect(scheduleContinuation).toHaveBeenCalledExactlyOnceWith(
        QUEUE.JOBS.FAILED_JOBS_CONTINUATION,
        'cleanup-failed-20261230080000-3',
        { cutoffIso: '2026-12-23T00:00:00.000Z', roundId: '20261230080000', sequence: 3 },
        30_000,
      )
      expect(mockCleanupContinuationsInc).toHaveBeenCalledExactlyOnceWith({ operation: 'failed_purge' })
    })

    it('stops before sleeping when elapsed + pause equals budgetMs exactly, and never pauses after a partial batch', async () => {
      // Exact boundary: elapsed (750) + pause (250) === budgetMs (1000) -> stop without sleeping
      repository.deleteFailedOlderThan.mockResolvedValueOnce(ok(batchOf(BATCH)))
      const sleepFn = vi.fn().mockResolvedValue(undefined)
      const scheduleContinuation = vi.fn().mockResolvedValue(undefined)
      const ticks = [0, 750]
      let i = 0

      const boundaryResult = await maintenance.purgeFailedEvents(new Date('2026-12-23T00:00:00.000Z'), {
        budgetMs: 1_000,
        pauseMs: 250,
        randomFn: () => 0,
        monotonicMs: () => ticks[i++] ?? 750,
        sleepFn,
        scheduleContinuation,
        roundId: '20261230080000',
      })
      expect(boundaryResult).toEqual({ acquired: true, completed: false, deleted: BATCH, batches: 1, continued: true })
      expect(sleepFn).not.toHaveBeenCalled()
      expect(repository.deleteFailedOlderThan).toHaveBeenCalledTimes(1)

      // Partial batch (< BATCH) even when elapsed exceeds budget -> completes cleanly without pausing or continuing
      repository.deleteFailedOlderThan.mockReset().mockResolvedValueOnce(ok(batchOf(10)))
      scheduleContinuation.mockClear()
      let partialClock = 0
      const partialResult = await maintenance.purgeFailedEvents(new Date('2026-12-23T00:00:00.000Z'), {
        budgetMs: 1_000,
        pauseMs: 250,
        randomFn: () => 0,
        monotonicMs: () => {
          const val = partialClock
          partialClock += 5_000
          return val
        },
        sleepFn,
        scheduleContinuation,
      })
      expect(partialResult).toEqual({ acquired: true, completed: true, deleted: 10, batches: 1, continued: false })
      expect(sleepFn).not.toHaveBeenCalled()
      expect(scheduleContinuation).not.toHaveBeenCalled()
    })

    it('stops at 60s time budget on 501+ rows and enqueues one deterministic continuation without colons', async () => {
      repository.deleteFailedOlderThan.mockResolvedValueOnce(ok(batchOf(BATCH)))
      let clock = 0
      const monotonicMs = () => {
        const current = clock
        clock += 61_000
        return current
      }
      const scheduleContinuation = vi.fn().mockResolvedValue(undefined)

      const result = await maintenance.purgeFailedEvents(new Date('2026-12-23T00:00:00.000Z'), {
        monotonicMs,
        randomFn: () => 0,
        sleepFn: vi.fn().mockResolvedValue(undefined),
        scheduleContinuation,
        roundId: '20261230080000',
        sequence: 0,
      })

      expect(result).toEqual({ acquired: true, completed: false, deleted: BATCH, batches: 1, continued: true })
      expect(scheduleContinuation).toHaveBeenCalledExactlyOnceWith(
        QUEUE.JOBS.FAILED_JOBS_CONTINUATION,
        'cleanup-failed-20261230080000-1',
        { cutoffIso: '2026-12-23T00:00:00.000Z', roundId: '20261230080000', sequence: 1 },
        30_000,
      )
      expect(mockRelease).toHaveBeenCalledOnce()
    })

    it('aborts immediately with LockLostError when distributed lock renewal fails mid-batch', async () => {
      repository.deleteExpired.mockResolvedValueOnce(ok(batchOf(BATCH))).mockResolvedValueOnce(ok(batchOf(BATCH)))
      mockRenew.mockResolvedValueOnce(true).mockResolvedValueOnce(false)

      await expect(
        maintenance.sweepExpiredEvents({ sleepFn: vi.fn().mockResolvedValue(undefined) }),
      ).rejects.toBeInstanceOf(LockLostError)

      expect(repository.deleteExpired).toHaveBeenCalledTimes(1)
      expect(mockRelease).toHaveBeenCalledOnce()
    })

    it('propagates repository errors and still releases the lock', async () => {
      const infraError = new InfraTestError()
      repository.deleteFailedOlderThan.mockResolvedValueOnce(err(infraError))

      await expect(maintenance.purgeFailedEvents()).rejects.toBe(infraError)
      expect(mockRelease).toHaveBeenCalledOnce()
    })
  })

  it('goes on after a full batch even when an event in it was reopened meanwhile', async () => {
    repository.deleteFailedOlderThan
      .mockResolvedValueOnce(ok({ deleted: BATCH - 1, hasMore: true }))
      .mockResolvedValueOnce(ok(batchOf(3)))

    const result = await maintenance.purgeFailedEvents(undefined, { pauseMs: 0 })

    expect(result).toMatchObject({ completed: true, deleted: BATCH + 2, batches: 2 })
  })

  it('counts each expired event as a password reset that was lost, and a purged failure as none', async () => {
    repository.deleteExpired.mockResolvedValueOnce(ok(batchOf(2)))
    repository.deleteFailedOlderThan.mockResolvedValueOnce(ok(batchOf(4)))

    await maintenance.sweepExpiredEvents()
    await maintenance.sweepExpiredEvents()
    await maintenance.purgeFailedEvents()

    expect(mockExpiredInc).toHaveBeenCalledExactlyOnceWith({ reason: 'too_late' }, 2)
  })
})
