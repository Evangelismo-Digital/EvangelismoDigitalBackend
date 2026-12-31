import { describe, it, expect, vi, beforeEach } from 'vitest'
import { DistributedLock } from './distributed-lock'
import { LockLostError, withDistributedLock } from './with-distributed-lock'

describe('withDistributedLock (Seam 1D: lock-loss safety)', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('throws LockLostError and aborts the batch loop immediately when renew() returns false', async () => {
    vi.spyOn(DistributedLock, 'acquire').mockResolvedValueOnce('tok-1')
    vi.spyOn(DistributedLock, 'renew').mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const releaseSpy = vi.spyOn(DistributedLock, 'release').mockResolvedValueOnce(undefined)

    let iterations = 0
    await expect(
      withDistributedLock({
        lockKey: 'lock:test',
        ttlMs: 5_000,
        work: async (renew) => {
          await renew()
          iterations += 1
          await renew()
          iterations += 1
        },
      }),
    ).rejects.toBeInstanceOf(LockLostError)

    expect(iterations).toBe(1)
    expect(releaseSpy).toHaveBeenCalledWith('lock:test', 'tok-1')
  })

  it('returns true when lock was acquired and false when skipped because another worker holds it', async () => {
    vi.spyOn(DistributedLock, 'acquire').mockResolvedValueOnce(null).mockResolvedValueOnce('tok-2')
    vi.spyOn(DistributedLock, 'release').mockResolvedValueOnce(undefined)

    const skipped = await withDistributedLock({
      lockKey: 'lock:test',
      ttlMs: 5_000,
      work: async () => undefined,
    })
    const acquired = await withDistributedLock({
      lockKey: 'lock:test',
      ttlMs: 5_000,
      work: async () => undefined,
    })

    expect(skipped).toBe(false)
    expect(acquired).toBe(true)
  })
})
