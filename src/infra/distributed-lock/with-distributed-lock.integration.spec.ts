/** Integration — work done under a lock shared by all workers, on a real Redis. */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { logger } from '@infra/logger'
import { closeAllRedisConnections, getRedisCache } from '@infra/redis/clients/clients'
import { withDistributedLock } from './with-distributed-lock'

const LOCK = 'lock:it:shared-work'
const redis = getRedisCache()
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

beforeEach(async () => {
  await redis.del(LOCK)
})

afterAll(async () => {
  await redis.del(LOCK)
  await closeAllRedisConnections()
})

describe('withDistributedLock', () => {
  it('lets one of ten workers in; the others leave quietly, and may enter afterwards', async () => {
    let done = 0
    const work = async () => {
      await wait(50)
      done += 1
    }
    const attempt = () => withDistributedLock({ lockKey: LOCK, ttlMs: 5_000, work })

    await Promise.all(Array.from({ length: 10 }, attempt))
    expect(done).toBe(1)

    await attempt()
    expect(done).toBe(2)
  })

  it('says so in the log when asked to, if another worker holds the lock', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    await redis.set(LOCK, 'another-worker', 'PX', 5_000)
    const work = vi.fn()

    await withDistributedLock({ lockKey: LOCK, ttlMs: 5_000, skippedMessage: 'busy', work })
    await withDistributedLock({ lockKey: LOCK, ttlMs: 5_000, work })

    expect(work).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledExactlyOnceWith('busy')
    expect(await redis.get(LOCK)).toBe('another-worker')
    warn.mockRestore()
  })

  it('hands the failure of the work to the caller and frees the lock', async () => {
    const failure = new Error('database is down')

    await expect(
      withDistributedLock({ lockKey: LOCK, ttlMs: 5_000, work: () => Promise.reject(failure) }),
    ).rejects.toBe(failure)

    expect(await redis.exists(LOCK)).toBe(0)
  })

  it('keeps the lock past its time limit while the work renews it', async () => {
    const intruder = vi.fn()

    await withDistributedLock({
      lockKey: LOCK,
      ttlMs: 200,
      work: async (renew) => {
        for (let i = 0; i < 4; i++) {
          await wait(100)
          await renew()
        }
        await withDistributedLock({ lockKey: LOCK, ttlMs: 200, work: intruder })
      },
    })

    expect(intruder).not.toHaveBeenCalled()
  })

  it('a worker that died frees the lock when its time limit ends', async () => {
    await redis.set(LOCK, 'dead-worker', 'PX', 150)
    const work = vi.fn()

    await vi.waitFor(
      async () => {
        await withDistributedLock({ lockKey: LOCK, ttlMs: 5_000, work })
        expect(work).toHaveBeenCalledOnce()
      },
      { timeout: 2_000, interval: 25 },
    )
  })
})
