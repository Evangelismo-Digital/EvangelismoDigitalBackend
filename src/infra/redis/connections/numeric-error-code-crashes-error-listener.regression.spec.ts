/**
 * Regression — an internal error of a worker was logged as a TypeError, not as itself.
 *
 * What broke: BullMQ gives some of its errors a numeric `code` (-1, -2…). The listener
 * that tells a Redis outage from a real error read `code` as text, threw inside the
 * `error` event, and BullMQ then reported that TypeError. The real reason a job could
 * not be finished never reached the logs or Sentry.
 *
 * Defect: WORKER-LOG-01 (seen while testing the outbox delivery, 2026-12-31).
 */
import { describe, expect, it } from 'vitest'
import { isRedisConnectivityError } from './redis-outage-logger'

describe('an error whose code is a number', () => {
  it('is told apart from an outage instead of crashing the listener', () => {
    const missingLock = Object.assign(new Error('Missing lock for job 1. moveToFinished'), { code: -2 })

    expect(isRedisConnectivityError(missingLock)).toBe(false)
  })

  // Counterweight: the codes that do mean an outage still count.
  it('does not change what an outage is', () => {
    expect(isRedisConnectivityError(Object.assign(new Error('x'), { code: 'econnrefused' }))).toBe(true)
  })
})
