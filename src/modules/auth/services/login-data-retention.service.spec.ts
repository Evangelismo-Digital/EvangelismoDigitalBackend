import { beforeEach, describe, expect, it, vi } from 'vitest'
import { err, ok, type Result } from '@common/utils/result'
import type { AppError } from '@common/errors/app-error'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { logger } from '@infra/logger'
import { LoginDataRetention } from './login-data-retention.service'

vi.mock('@infra/logger', () => ({ logger: { info: vi.fn() } }))

const NOW = new Date('2026-12-26T03:00:00Z')

describe('LoginDataRetention', () => {
  const deleteOlderThan = vi.fn<(cutoff: Date, batch: number) => Promise<Result<number, AppError>>>()
  const clearExpiredResetTokens = vi.fn<(now: Date) => Promise<Result<number, AppError>>>()
  const retention = new LoginDataRetention({ deleteOlderThan }, { clearExpiredResetTokens })

  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers({ now: NOW })
  })

  it('erases login records batch by batch (500 rows) until one comes back incomplete, and logs the total', async () => {
    deleteOlderThan.mockResolvedValueOnce(ok(500)).mockResolvedValueOnce(ok(500)).mockResolvedValueOnce(ok(3))

    expect(await retention.eraseOldLoginRecords()).toEqual({ completed: true })

    // 184 days before: never less than 6 calendar months.
    const cutoff = new Date('2026-06-25T03:00:00Z')
    expect(deleteOlderThan.mock.calls).toEqual([
      [cutoff, 500],
      [cutoff, 500],
      [cutoff, 500],
    ])
    expect(logger.info).toHaveBeenCalledExactlyOnceWith(
      { deleted: 1_003 },
      'Registros de login com mais de 6 meses apagados',
    )
  })

  it('stops cleanly when the execution budget is reached even if more batches remain', async () => {
    let clock = 100_000
    const sleepFn = vi.fn<(_delayMs: number) => Promise<void>>().mockResolvedValue(undefined)
    const bounded = new LoginDataRetention(
      { deleteOlderThan },
      { clearExpiredResetTokens },
      { budgetMs: 60_000, pauseMs: 25, monotonicMs: () => clock, sleepFn },
    )
    deleteOlderThan.mockImplementation(async () => {
      clock += 30_000
      return ok(500)
    })

    // Not done: the overdue alert must see it if this happens every night.
    expect(await bounded.eraseOldLoginRecords()).toEqual({ completed: false })

    // First batch takes 30s (< 60s budget) -> pauses once and runs a second batch.
    // Second batch hits 60s (=== budgetMs) -> must NOT pause and must stop loop.
    expect(deleteOlderThan).toHaveBeenCalledTimes(2)
    expect(sleepFn).toHaveBeenCalledExactlyOnceWith(25)
    expect(logger.info).toHaveBeenCalledExactlyOnceWith(
      { deleted: 1_000 },
      'Registros de login com mais de 6 meses apagados',
    )
  })

  it('always runs at least one batch even when budgetMs is 0 and skips pause after partial batch or exceeded budget', async () => {
    let clock = 50_000
    const sleepFn = vi.fn<(_delayMs: number) => Promise<void>>().mockResolvedValue(undefined)
    const zeroBudget = new LoginDataRetention(
      { deleteOlderThan },
      { clearExpiredResetTokens },
      { budgetMs: 0, pauseMs: 10, monotonicMs: () => clock, sleepFn },
    )
    deleteOlderThan.mockResolvedValueOnce(ok(500))

    await zeroBudget.eraseOldLoginRecords()

    expect(deleteOlderThan).toHaveBeenCalledTimes(1)
    expect(sleepFn).not.toHaveBeenCalled()

    deleteOlderThan.mockReset()
    sleepFn.mockReset()
    clock = 50_000
    const withPause = new LoginDataRetention(
      { deleteOlderThan },
      { clearExpiredResetTokens },
      { budgetMs: 60_000, pauseMs: 15, monotonicMs: () => clock, sleepFn },
    )
    deleteOlderThan.mockResolvedValueOnce(ok(12))

    await withPause.eraseOldLoginRecords()

    expect(deleteOlderThan).toHaveBeenCalledTimes(1)
    expect(sleepFn).not.toHaveBeenCalled()
  })

  it('uses default setTimeout-backed sleepFn when pauseMs > 0 and no custom sleepFn is provided', async () => {
    let clock = 10_000
    const withDefaultSleep = new LoginDataRetention(
      { deleteOlderThan },
      { clearExpiredResetTokens },
      { budgetMs: 60_000, pauseMs: 50, monotonicMs: () => clock },
    )
    deleteOlderThan
      .mockImplementationOnce(async () => {
        clock += 1_000
        return ok(500)
      })
      .mockImplementationOnce(async () => {
        clock += 1_000
        return ok(5)
      })

    let settled = false
    const runPromise = withDefaultSleep.eraseOldLoginRecords().then(() => {
      settled = true
    })

    await vi.advanceTimersByTimeAsync(49)
    expect(settled).toBe(false)
    expect(deleteOlderThan).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1)
    await runPromise

    expect(settled).toBe(true)
    expect(deleteOlderThan).toHaveBeenCalledTimes(2)
  })

  it('stops and hands over the failure when a batch fails', async () => {
    const failure = new DatabaseQueryError(new Error('down'))
    deleteOlderThan.mockResolvedValueOnce(ok(500)).mockResolvedValueOnce(err(failure))

    await expect(retention.eraseOldLoginRecords()).rejects.toBe(failure)

    expect(deleteOlderThan).toHaveBeenCalledTimes(2)
    expect(logger.info).not.toHaveBeenCalled()
  })

  it('clears the reset links expired by now, and logs how many', async () => {
    clearExpiredResetTokens.mockResolvedValue(ok(4))

    await retention.clearExpiredResetLinks()

    expect(clearExpiredResetTokens).toHaveBeenCalledExactlyOnceWith(NOW)
    expect(logger.info).toHaveBeenCalledExactlyOnceWith(
      { cleared: 4 },
      'Links de redefinição de senha vencidos apagados',
    )
  })

  it('hands over the failure to clear them', async () => {
    const failure = new DatabaseQueryError(new Error('down'))
    clearExpiredResetTokens.mockResolvedValue(err(failure))

    await expect(retention.clearExpiredResetLinks()).rejects.toBe(failure)
  })
})
