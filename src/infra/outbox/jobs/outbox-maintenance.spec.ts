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

function makeRepository() {
  return {
    deleteExpired: vi.fn().mockResolvedValue(ok(0)),
    deleteFailedOlderThan: vi.fn().mockResolvedValue(ok(0)),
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
      repository.countValidOlderThan.mockResolvedValueOnce(ok({ pending: 2, sending: 1 }))

      const result = await maintenance.purgeOldEvents()

      expect(result).toEqual({ acquired: true, completed: true, deleted: 0, batches: 0, continued: false })
      expect(logger.warn).toHaveBeenCalledWith(
        { pending: 2, sending: 1, days: OUTBOX_CONSTANTS.RETENTION.DAYS },
        OUTBOX_LOGS.RETENTION_PURGED_NON_TERMINAL,
      )
      expect(mockRelease).toHaveBeenCalledOnce()
    })

    it('returns acquired=false when lock is held by another pod', async () => {
      mockAcquire.mockResolvedValueOnce(null)

      const result = await maintenance.purgeOldEvents()

      expect(result.acquired).toBe(false)
      expect(repository.countValidOlderThan).not.toHaveBeenCalled()
    })
  })

  describe('sweepExpiredEvents & purgeFailedEvents (T13: 500-row batches, jittered pause, budget & continuation)', () => {
    it('deletes in 500-row batches with jittered pause until partial batch finishes cleanly', async () => {
      repository.deleteFailedOlderThan.mockResolvedValueOnce(ok(BATCH)).mockResolvedValueOnce(ok(15))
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
      expect(mockRenew).toHaveBeenCalledTimes(2)
      expect(mockRelease).toHaveBeenCalledOnce()
    })

    it('stops at 60s time budget on 501+ rows and enqueues one deterministic continuation without colons', async () => {
      repository.deleteFailedOlderThan.mockResolvedValueOnce(ok(BATCH))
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
      repository.deleteExpired.mockResolvedValueOnce(ok(BATCH)).mockResolvedValueOnce(ok(BATCH))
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
})
