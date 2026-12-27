/**
 * Regression — after a Redis restart, whatever used the cache connection stayed
 * broken until someone restarted the process.
 *
 * What broke: `retryStrategy` answered `null` from the third attempt on. To ioredis
 * that means "never again", so an outage longer than ~150 ms closed the connection
 * for good: no geocoding cache, no distributed lock, no duplicate check in the mail
 * worker, and every marketing signup put back with `gate_unavailable`.
 *
 * Defect: CTCT-SIGNUP-11 (caught during the live test, 2026-12-26).
 */
import { EventEmitter } from 'node:events'
import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'

const { RedisConstructor } = vi.hoisted(() => ({ RedisConstructor: vi.fn() }))

vi.mock('@config/env/index', () => ({ env: { REDIS_HOST: 'localhost', REDIS_PORT: 6379, REDIS_PASSWORD: '' } }))
vi.mock('@infra/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('ioredis', () => ({
  default: RedisConstructor.mockImplementation(function FakeRedisConstructor() {
    return new EventEmitter()
  }),
}))

import { createRedisCacheConnection } from './redis-cache-connection'

createRedisCacheConnection()
const options = RedisConstructor.mock.calls[0]?.[0] as {
  retryStrategy: (times: number) => unknown
  maxRetriesPerRequest: number
  commandTimeout: number
}

describe('the cache connection after a long Redis outage', () => {
  it('never stops trying to reconnect, however long the outage (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 10_000_000 }), (times) => {
        const wait = options.retryStrategy(times)
        expect(wait).toBeTypeOf('number')
        expect(wait).toBeGreaterThan(0)
        expect(wait).toBeLessThanOrEqual(500)
      }),
    )
  })

  // Counterweight: reconnecting forever must not make callers wait forever.
  it('still makes each command give up within a second', () => {
    expect(options.maxRetriesPerRequest).toBe(1)
    expect(options.commandTimeout).toBe(1_000)
  })
})
