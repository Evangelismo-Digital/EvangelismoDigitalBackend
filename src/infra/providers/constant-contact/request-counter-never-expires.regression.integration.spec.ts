/**
 * Regression — a daily request counter could stay in Redis forever.
 *
 * What broke: the counter was created by one command and given its expiry by a
 * second one, sent only when the count was 1. A worker that lost Redis or died in
 * between left a key without an expiry, and no later request would ever set it.
 *
 * Defect: CTCT-SIGNUP-10 (found reading the code, 2026-12-26).
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { isOk } from '@common/utils/result'
import { closeAllRedisConnections, getRedisCache } from '@infra/redis/clients/clients'
import { ConstantContactAdmission, type ConstantContactRedis } from './constant-contact-admission'

const NOON = Date.parse('2099-01-01T12:00:00Z')
const KEY = 'ctct:requests:2099-01-01'
const redis = getRedisCache()
const admissionOn = (connection: ConstantContactRedis) =>
  new ConstantContactAdmission(
    connection,
    async () => true,
    () => NOON,
  )

/** A connection lost right after the first command it carries. */
function lostAfterFirstCommand(): ConstantContactRedis {
  return new Proxy(redis, {
    get(target, name) {
      if (name === 'pexpireat') return async () => Promise.reject(new Error('Connection is closed.'))
      const value: unknown = Reflect.get(target, name)
      return typeof value === 'function' ? (value.bind(target) as unknown) : value
    },
  }) as unknown as ConstantContactRedis
}

beforeEach(async () => {
  await redis.del(KEY)
})

afterAll(async () => {
  await redis.del(KEY)
  await closeAllRedisConnections()
})

describe('the daily request counter', () => {
  it('has its expiry from the moment it exists, even if the worker is cut off', async () => {
    await admissionOn(lostAfterFirstCommand()).admit()

    expect(await redis.pexpiretime(KEY)).toBe(Date.parse('2099-01-02T01:00:00Z'))
  })

  // Counterweight: setting the expiry must not restart the count.
  it('still counts every request of the day', async () => {
    const admission = admissionOn(redis)

    const results = await Promise.all(Array.from({ length: 5 }, () => admission.admit()))

    expect(results.every(isOk)).toBe(true)
    expect(await redis.get(KEY)).toBe('5')
  })
})
