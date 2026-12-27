import type { Redis } from 'ioredis'
import { ok, err, Result } from '@common/utils/result'
import { ConstantContactError } from './errors/constant-contact-error'
import { ApiAdmission, msUntilNextUtcMidnight } from './constant-contact-api-client'

/**
 * Counts every Constant Contact request, across workers, before it is sent.
 *
 * - Per second: the existing RedisRateLimiter (`CONSTANT_CONTACT_API`, 4/s). A
 *   request over it waits its turn briefly instead of failing the try.
 * - Per day: a counter keyed by the UTC date. A rolling 24-hour window would not
 *   line up with the provider's 00:00 UTC reset.
 *
 * Fails CLOSED when Redis cannot count: the quota is the provider's, and a worker
 * that cannot count must not spend it. Pausing the queue is not decided here —
 * that is MarketingQueueControlRepository, which survives a Redis restart.
 */
export const CTCT_DAILY_LIMIT = 10_000
const COUNTER_GRACE_MS = 60 * 60 * 1000
const TURN_TRIES = 5
const TURN_WAIT_MS = 300

export type ConstantContactRedis = Pick<Redis, 'multi'>

export class ConstantContactAdmission implements ApiAdmission {
  constructor(
    private readonly redis: ConstantContactRedis,
    private readonly perSecond: () => Promise<boolean>,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  async admit(): Promise<Result<void, ConstantContactError>> {
    try {
      return (await this.waitForTurn())
        ? await this.countToday()
        : err(new ConstantContactError('rate_limited_locally'))
    } catch {
      return err(new ConstantContactError('gate_unavailable'))
    }
  }

  private async waitForTurn(): Promise<boolean> {
    for (let attempt = 1; attempt <= TURN_TRIES; attempt++) {
      if (await this.perSecond()) return true
      if (attempt < TURN_TRIES) await this.sleep(TURN_WAIT_MS)
    }
    return false
  }

  private async countToday(): Promise<Result<void, ConstantContactError>> {
    const now = this.now()
    const key = `ctct:requests:${new Date(now).toISOString().slice(0, 10)}`
    const count = await this.increment(key, now + msUntilNextUtcMidnight(now) + COUNTER_GRACE_MS)

    return count > CTCT_DAILY_LIMIT
      ? err(new ConstantContactError('quota_exceeded', { retryAfterMs: msUntilNextUtcMidnight(now) }))
      : ok(undefined)
  }

  /** One transaction, so a worker cut off halfway cannot leave a counter that never expires. */
  private async increment(key: string, expiresAt: number): Promise<number> {
    const replies = await this.redis.multi().incr(key).pexpireat(key, expiresAt).exec()
    const [error, count] = replies?.[0] ?? []
    if (error || typeof count !== 'number') throw error ?? new Error('Redis did not count the request')

    return count
  }
}
