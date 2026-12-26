import { describe, it, expect, beforeEach } from 'vitest'
import { isOk, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { MarketingQueueControlRepository } from './marketing-queue-control-repository.interface'

export interface MarketingQueueControlUnderTest {
  create: () => Promise<MarketingQueueControlRepository> | MarketingQueueControlRepository
  passTime: (ms: number) => Promise<void> | void
}

const MINUTE = 60_000

function unwrap<T>(result: Result<T, AppError>): T {
  if (!isOk(result)) throw result.error
  return result.value
}

export function describeMarketingQueueControlContract(label: string, setup: MarketingQueueControlUnderTest): void {
  describe(`MarketingQueueControlRepository contract — ${label}`, () => {
    let control: MarketingQueueControlRepository

    beforeEach(async () => {
      control = await setup.create()
    })

    const gate = async () => unwrap(await control.gate())

    it('is open until something pauses it', async () => {
      expect(await gate()).toEqual({ open: true })
      expect(unwrap(await control.pausedByHandForMs())).toBe(0)
    })

    it('closes for the given time, says why, then opens by itself', async () => {
      unwrap(await control.pauseFor(10 * MINUTE, 'throttled'))

      const closed = await gate()
      expect(closed).toMatchObject({ open: false, reason: 'throttled' })
      const remaining = closed.open ? 0 : Number(closed.remainingMs)
      expect(remaining).toBeGreaterThan(9 * MINUTE)
      expect(remaining).toBeLessThanOrEqual(10 * MINUTE)

      await setup.passTime(10 * MINUTE + 1_000)
      expect(await gate()).toEqual({ open: true })
    })

    it('keeps the longer of two pauses, with its own reason', async () => {
      unwrap(await control.pauseFor(60 * MINUTE, 'invalid_grant'))
      unwrap(await control.pauseFor(MINUTE, 'throttled'))
      expect(await gate()).toMatchObject({ reason: 'invalid_grant' })

      unwrap(await control.pauseFor(120 * MINUTE, 'quota_exceeded'))
      expect(await gate()).toMatchObject({ reason: 'quota_exceeded' })
    })

    it('stays paused by hand until resumed, whatever else happens', async () => {
      unwrap(await control.pauseByHand())
      unwrap(await control.pauseFor(MINUTE, 'throttled'))
      unwrap(await control.liftAutomaticPause())
      await setup.passTime(2 * 24 * 60 * MINUTE)

      expect(await gate()).toEqual({ open: false, reason: 'paused_by_hand', remainingMs: null })
      expect(unwrap(await control.pausedByHandForMs())).toBeGreaterThanOrEqual(2 * 24 * 60 * MINUTE)

      unwrap(await control.resume())
      expect(await gate()).toEqual({ open: true })
      expect(unwrap(await control.pausedByHandForMs())).toBe(0)
    })

    it('does not restart the clock when paused by hand twice', async () => {
      unwrap(await control.pauseByHand())
      await setup.passTime(5 * MINUTE)
      unwrap(await control.pauseByHand())

      expect(unwrap(await control.pausedByHandForMs())).toBeGreaterThanOrEqual(5 * MINUTE)
    })

    it('counts failures in a row across workers, and a success starts over', async () => {
      const counts = await Promise.all([control.recordFailure(), control.recordFailure(), control.recordFailure()])
      expect(counts.map(unwrap).sort()).toEqual([1, 2, 3])

      unwrap(await control.recordSuccess())
      expect(unwrap(await control.recordFailure())).toBe(1)
    })

    it.each(['resume', 'liftAutomaticPause'] as const)(
      '%s ends an automatic pause and forgets failures',
      async (action) => {
        unwrap(await control.recordFailure())
        unwrap(await control.pauseFor(60 * MINUTE, 'invalid_grant'))

        unwrap(await control[action]())

        expect(await gate()).toEqual({ open: true })
        expect(unwrap(await control.recordFailure())).toBe(1)
      },
    )
  })
}
