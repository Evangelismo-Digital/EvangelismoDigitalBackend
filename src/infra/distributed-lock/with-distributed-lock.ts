import { logger } from '@infra/logger'
import { DistributedLock } from './distributed-lock'

export class LockLostError extends Error {
  constructor(public readonly lockKey: string) {
    super(`Distributed lock lost during execution: ${lockKey}`)
    this.name = 'LockLostError'
  }
}

export interface WithDistributedLockParams {
  lockKey: string
  /** Safety ceiling against a crashed holder deadlocking the key forever. */
  ttlMs: number
  /**
   * Logged at warn when the lock was already held. Omit where contention is
   * routine and expected.
   */
  skippedMessage?: string | null
  work: (renew: () => Promise<void>) => Promise<void>
}

/**
 * Runs `work` while holding a distributed lock, releasing it whatever happens.
 * Returns `true` when the lock was acquired and `work` ran, or `false` when
 * skipped because another worker held the lock. Aborts with `LockLostError` if
 * a renewal fails mid-execution so batch loops never continue unlocked.
 */
export async function withDistributedLock(params: WithDistributedLockParams): Promise<boolean> {
  const { lockKey, ttlMs, skippedMessage, work } = params
  const token = await DistributedLock.acquire(lockKey, ttlMs)

  if (!token) {
    if (skippedMessage) logger.warn(skippedMessage)
    return false
  }

  try {
    await work(async () => {
      const renewed = await DistributedLock.renew(lockKey, token, ttlMs)
      if (!renewed) {
        throw new LockLostError(lockKey)
      }
    })
    return true
  } finally {
    await DistributedLock.release(lockKey, token)
  }
}
