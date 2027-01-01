import { AnalyticsRepository } from '@modules/analytics/repositories/analytics-repository.interface'
import { Result, isErr } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { env } from '@config/env/index'
import { logger } from '@infra/logger'
import { withDistributedLock } from '@infra/distributed-lock/with-distributed-lock'
import {
  collectMetricsAnalyticsRetentionDeleted,
  collectMetricsAnalyticsRetentionRuns,
} from '@infra/metrics/analytics-metrics'
import { ANALYTICS_CONSTANTS, ANALYTICS_LOGS } from '@common/messages/constants/analytics/analytics'
import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import ms from 'ms'

type PurgeStep = (cutoff: Date, batchSize: number) => Promise<Result<number, AppError>>

interface RetentionTarget {
  table: string
  days: number
  purge: PurgeStep
}

/**
 * Daily deletion of analytics past its retention window (§5.3).
 *
 * Order matters: events, then sessions, then visitors. Deleting a visitor
 * cascades to its sessions and their events, so purging the leaves first keeps
 * each cascade small and predictable rather than having one visitor delete
 * remove hundreds of thousands of rows in a single statement.
 *
 * Written as a cron phase in the worker, mirroring `OutboxMaintenance`, rather
 * than as the BullMQ job the specification suggested: this repo already has a
 * scheduler with a distributed lock and batching, and a nightly DELETE does not
 * need a queue, a worker and a retry policy to go with it.
 */
export class AnalyticsRetention {
  private readonly LOCK_TTL_MS = ANALYTICS_CONSTANTS.LOCK_TTL_MS.DEFAULT

  constructor(private readonly analyticsRepository: AnalyticsRepository) {}

  /** `completed` only when every table has nothing left to erase. */
  async purgeExpiredData(): Promise<{ completed: boolean }> {
    let hasMore = false
    const acquired = await withDistributedLock({
      lockKey: ANALYTICS_CONSTANTS.LOCK_KEYS.ANALYTICS_RETENTION,
      ttlMs: this.LOCK_TTL_MS,
      work: async (renew) => {
        collectMetricsAnalyticsRetentionRuns?.inc()

        const deleted: Record<string, number> = {}
        const failures: AppError[] = []

        for (const target of this.targets()) {
          const purged = await this.purgeInBatches(target, renew)
          deleted[target.table] = purged.deleted
          if (purged.error) failures.push(purged.error)
          hasMore ||= purged.hasMore
        }

        logger.info({ deleted }, ANALYTICS_LOGS.RETENTION_DONE)
        // Only now: every table had its turn, and the worker still learns to retry.
        if (failures.length > 0) throw failures[0]
      },
    })
    return { completed: acquired && !hasMore }
  }

  private targets(): RetentionTarget[] {
    return [
      {
        table: 'analytics_events',
        days: env.ANALYTICS_RETENTION_EVENTS_DAYS,
        purge: (cutoff, size) => this.analyticsRepository.purgeEventsOlderThan(cutoff, size),
      },
      {
        table: 'analytics_sessions',
        days: env.ANALYTICS_RETENTION_SESSIONS_DAYS,
        purge: (cutoff, size) => this.analyticsRepository.purgeSessionsOlderThan(cutoff, size),
      },
      {
        table: 'analytics_visitors',
        days: env.ANALYTICS_RETENTION_VISITORS_DAYS,
        purge: (cutoff, size) => this.analyticsRepository.purgeVisitorsInactiveSince(cutoff, size),
      },
    ]
  }

  /**
   * Loops one bounded batch at a time, renewing the lock between them, until a
   * pass deletes nothing or the per-run ceiling is reached.
   *
   * A repository failure ENDS this target and is handed back rather than thrown:
   * retention is not transactional, and aborting the whole sweep because one
   * table erred would let the other two grow unbounded.
   */
  private isBudgetExhausted(batch: number, startedAt: number): boolean {
    return batch > 0 && performance.now() - startedAt >= OUTBOX_CONSTANTS.RETENTION.BUDGET_MS
  }

  private async purgeInBatches(
    target: RetentionTarget,
    renew: () => Promise<void>,
  ): Promise<{ deleted: number; hasMore: boolean; error?: AppError }> {
    const cutoff = new Date(Date.now() - ms(`${target.days}d`))
    const startedAt = performance.now()
    let deleted = 0

    for (let batch = 0; batch < ANALYTICS_CONSTANTS.RETENTION.MAX_BATCHES_PER_RUN; batch++) {
      if (this.isBudgetExhausted(batch, startedAt)) break

      const result = await target.purge(cutoff, ANALYTICS_CONSTANTS.RETENTION.BATCH_SIZE)

      if (isErr(result)) {
        logger.error({ error: result.error, table: target.table }, ANALYTICS_LOGS.RETENTION_ERROR)
        return { deleted, hasMore: true, error: result.error }
      }
      if (result.value === 0) return { deleted, hasMore: false }

      deleted += result.value
      collectMetricsAnalyticsRetentionDeleted?.inc({ table: target.table }, result.value)

      await renew()
    }

    return { deleted, hasMore: true }
  }
}
