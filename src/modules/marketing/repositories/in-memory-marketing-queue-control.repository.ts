import { ok, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { MarketingQueueControlRepository, QueueGate } from './marketing-queue-control-repository.interface'

/** Test double; held to the same contract as the Prisma implementation. */
export class InMemoryMarketingQueueControlRepository implements MarketingQueueControlRepository {
  private pause: { until: number; reason: string } | null = null
  private pausedByHandAt: number | null = null
  private failures = 0

  constructor(private readonly now: () => number = Date.now) {}

  async gate(): Promise<Result<QueueGate, AppError>> {
    if (this.pausedByHandAt !== null) return ok({ open: false, reason: 'paused_by_hand', remainingMs: null })
    if (this.pause && this.pause.until > this.now()) {
      return ok({ open: false, reason: this.pause.reason, remainingMs: this.pause.until - this.now() })
    }
    return ok({ open: true })
  }

  async pauseFor(ms: number, reason: string): Promise<Result<void, AppError>> {
    const until = this.now() + ms
    if (!this.pause || until > this.pause.until) this.pause = { until, reason }
    return ok(undefined)
  }

  async liftAutomaticPause(): Promise<Result<void, AppError>> {
    this.pause = null
    this.failures = 0
    return ok(undefined)
  }

  async pauseByHand(): Promise<Result<void, AppError>> {
    this.pausedByHandAt ??= this.now()
    return ok(undefined)
  }

  async resume(): Promise<Result<void, AppError>> {
    this.pausedByHandAt = null
    return this.liftAutomaticPause()
  }

  async recordFailure(): Promise<Result<number, AppError>> {
    this.failures += 1
    return ok(this.failures)
  }

  async recordSuccess(): Promise<Result<void, AppError>> {
    this.failures = 0
    return ok(undefined)
  }

  async pausedByHandForMs(): Promise<Result<number, AppError>> {
    return ok(this.pausedByHandAt === null ? 0 : this.now() - this.pausedByHandAt)
  }
}
