import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { ConstantContactError, PAUSING_REASONS } from '@infra/providers/constant-contact/errors/constant-contact-error'
import { crashWaitsMs, decideAfterFailure, MAX_TRIES, outagePauseMs, retryWaitMs } from './signup-retry-policy'

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const steady = () => 0.5 // no jitter: exactly the middle

describe('retryWaitMs', () => {
  it.each([
    [1, 30 * SECOND],
    [2, 2 * MINUTE],
    [3, 8 * MINUTE],
    [4, 32 * MINUTE],
    [5, 128 * MINUTE],
    [6, 6 * HOUR],
    [17, 6 * HOUR],
  ])('waits the agreed time after try %i', (tries, expected) => {
    expect(retryWaitMs(tries, steady)).toBe(expected)
  })

  it('varies each wait by 20% either way, so signups do not all come back together', () => {
    expect(retryWaitMs(2, () => 0)).toBe(96 * SECOND)
    expect(retryWaitMs(2, () => 1)).toBe(144 * SECOND)
  })

  it('never exceeds 6 hours nor shrinks from one try to the next until it gets there (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: MAX_TRIES }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (tries, a, b) => {
          const wait = retryWaitMs(tries, () => a)
          expect(wait).toBeGreaterThanOrEqual(24 * SECOND)
          expect(wait).toBeLessThanOrEqual(6 * HOUR)
          if (tries < 5) expect(retryWaitMs(tries + 1, () => b)).toBeGreaterThan(wait)
        },
      ),
    )
  })

  it('spreads the 18 tries over about three days', () => {
    const total = Array.from({ length: MAX_TRIES - 1 }, (_, i) => retryWaitMs(i + 1, steady)).reduce((a, b) => a + b)
    expect(MAX_TRIES).toBe(18)
    expect(total / HOUR).toBeCloseTo(74.84, 1)
  })
})

describe('crashWaitsMs', () => {
  it('frees a signup at once after its first crash, then waits longer each time', () => {
    expect(crashWaitsMs()).toHaveLength(MAX_TRIES)
    expect(crashWaitsMs().slice(0, 4)).toEqual([0, 2 * MINUTE, 8 * MINUTE, 32 * MINUTE])
    expect(crashWaitsMs().at(-1)).toBe(6 * HOUR)
  })
})

describe('outagePauseMs', () => {
  it.each([
    [0, null],
    [4, null],
    [5, 1 * MINUTE],
    [6, 2 * MINUTE],
    [7, 4 * MINUTE],
    [8, 8 * MINUTE],
    [9, 15 * MINUTE],
    [500, 15 * MINUTE],
  ])('after %i failures in a row pauses for %s ms', (failures, expected) => {
    expect(outagePauseMs(failures)).toBe(expected)
  })
})

describe('decideAfterFailure', () => {
  const decide = (error: ConstantContactError, tries = 1) => decideAfterFailure(error, { tries, random: steady })

  it.each(['provider_unavailable', 'timeout', 'network_error', 'invalid_token_response'] as const)(
    'retries later on %s and counts it towards an outage',
    (reason) => {
      expect(decide(new ConstantContactError(reason), 2)).toEqual({
        kind: 'retry',
        reason,
        delayMs: 2 * MINUTE,
      })
    },
  )

  it('gives up only on the 18th failed try', () => {
    const down = new ConstantContactError('provider_unavailable')
    expect(decide(down, 17)).toMatchObject({ kind: 'retry' })
    expect(decide(down, 18)).toEqual({ kind: 'dead', reason: 'tries_exhausted', outage: true })
  })

  it.each([
    ['a refused address', new ConstantContactError('validation_rejected', { httpStatus: 400 }), 'validation_rejected'],
    [
      'any other invalid request',
      new ConstantContactError('unexpected_response', { httpStatus: 409 }),
      'unexpected_response',
    ],
    [
      'the lowest invalid request',
      new ConstantContactError('unexpected_response', { httpStatus: 400 }),
      'unexpected_response',
    ],
  ])('gives up at once on %s', (_label, error, reason) => {
    expect(decide(error)).toEqual({ kind: 'dead', reason, outage: false })
  })

  it.each([undefined, 302, 399, 500])('retries an answer it does not understand (%s)', (httpStatus) => {
    expect(decide(new ConstantContactError('unexpected_response', { httpStatus }))).toMatchObject({ kind: 'retry' })
  })

  it.each([...PAUSING_REASONS, 'target_forbidden', 'target_not_found', 'target_mismatch'] as const)(
    'pauses everyone for an hour on %s, spending nobody a try',
    (reason) => {
      expect(decide(new ConstantContactError(reason), 18)).toEqual({ kind: 'pause', reason, pauseMs: HOUR })
    },
  )

  it('pauses for as long as Constant Contact asks when throttled, or a minute if it does not say', () => {
    expect(decide(new ConstantContactError('throttled', { retryAfterMs: 7_000 }))).toEqual({
      kind: 'pause',
      reason: 'throttled',
      pauseMs: 7_000,
    })
    expect(decide(new ConstantContactError('throttled'))).toMatchObject({ kind: 'pause', pauseMs: MINUTE })
  })

  it('pauses until the daily reset when the quota is spent', () => {
    expect(decide(new ConstantContactError('quota_exceeded', { retryAfterMs: 5 * HOUR }))).toEqual({
      kind: 'pause',
      reason: 'quota_exceeded',
      pauseMs: 5 * HOUR,
    })
  })

  it.each([
    ['shutting_down', 0],
    ['refresh_in_progress', 5 * SECOND],
    ['rate_limited_locally', 5 * SECOND],
    ['gate_unavailable', 30 * SECOND],
    ['token_store_unavailable', 30 * SECOND],
  ] as const)('puts the signup back without spending a try on %s', (reason, delayMs) => {
    expect(decide(new ConstantContactError(reason), 18)).toEqual({ kind: 'put_back', reason, delayMs })
  })
})
