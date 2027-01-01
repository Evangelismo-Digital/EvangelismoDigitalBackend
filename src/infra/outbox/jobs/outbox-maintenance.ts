import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { logger } from '@infra/logger'
import { withDistributedLock } from '@infra/distributed-lock/with-distributed-lock'
import { AppError } from '@common/errors/app-error'
import { Result, isErr } from '@common/utils/result'
import type { IOutboxRepository, OutboxBatchDeletion } from '@infra/outbox/repositories/outbox-repository.interface'
import { OUTBOX_LOGS } from '@common/messages/constants/logs/outbox'
import { enqueueMaintenanceContinuation } from '@infra/outbox/queue/maintenance-queue'
import { IMaintenanceJobData } from '@infra/outbox/interfaces/maintenance-job-data.interface'
import {
  collectMetricsOutboxCleanupBatches,
  collectMetricsOutboxCleanupContinuations,
  collectMetricsOutboxEventsExpired,
  collectMetricsOutboxMaintenanceDeleted,
} from '@infra/metrics/outbox-metrics'
import ms from 'ms'

export interface CleanupRunOptions {
  cutoff?: Date
  roundId?: string
  sequence?: number
  budgetMs?: number
  pauseMs?: number
  monotonicMs?: () => number
  randomFn?: () => number
  sleepFn?: (ms: number) => Promise<void>
  scheduleContinuation?: (jobName: string, jobId: string, data: IMaintenanceJobData, delayMs: number) => Promise<void>
}

export interface CleanupRunResult {
  acquired: boolean
  completed: boolean
  deleted: number
  batches: number
  continued: boolean
}

function jitteredDelayMs(baseMs: number, jitter: number, randomFn: () => number): number {
  const u = Math.min(1, Math.max(0, randomFn()))
  return Math.round(baseMs * (1 - jitter * u))
}

function formatRoundId(date: Date): string {
  return date.toISOString().replaceAll(/\D/g, '').slice(0, 14)
}

interface IncrementalDeleteParams {
  operation: string
  lockKey: string
  continuationJobName: string
  continuationPrefix: string
  cutoff: Date
  options: CleanupRunOptions
  deleteBatch: (size: number) => Promise<Result<OutboxBatchDeletion, AppError>>
  /** Called with the rows each batch erased, when there were any. */
  onDeleted?: (count: number) => void
}

interface DeleteLoopRuntime {
  monotonic: () => number
  randomFn: () => number
  sleepFn: (ms: number) => Promise<void>
  budgetMs: number
  pauseMs: number
  batchSize: number
}

function resolveDeleteRuntime(options: CleanupRunOptions): DeleteLoopRuntime {
  return {
    monotonic: options.monotonicMs ?? (() => performance.now()),
    randomFn: options.randomFn ?? Math.random,
    sleepFn: options.sleepFn ?? ((delay: number) => new Promise((r) => setTimeout(r, delay))),
    budgetMs: options.budgetMs ?? OUTBOX_CONSTANTS.RETENTION.BUDGET_MS,
    pauseMs: options.pauseMs ?? OUTBOX_CONSTANTS.RETENTION.PAUSE_MS,
    batchSize: OUTBOX_CONSTANTS.RETENTION.BATCH_SIZE,
  }
}

export class OutboxMaintenance {
  private readonly LOCK_TTL_MS = OUTBOX_CONSTANTS.LOCK_TTL_MS.DEFAULT

  constructor(private readonly outboxRepository: IOutboxRepository) {}

  async sweepExpiredEvents(options: CleanupRunOptions = {}): Promise<CleanupRunResult> {
    const cutoff = options.cutoff ?? new Date()
    const result = await this.runIncrementalDelete({
      operation: 'expiry_sweep',
      lockKey: OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_EXPIRY_SWEEP,
      continuationJobName: QUEUE.JOBS.EXPIRY_SWEEP_CONTINUATION,
      continuationPrefix: 'cleanup-expiry',
      cutoff,
      options,
      deleteBatch: (size) => this.outboxRepository.deleteExpired(cutoff, size),
      // An event that expired here was a password reset nobody could send in time.
      onDeleted: (count) => collectMetricsOutboxEventsExpired?.inc({ reason: 'too_late' }, count),
    })

    if (result.deleted > 0)
      logger.info({ deleted: result.deleted, completed: result.completed }, OUTBOX_LOGS.EXPIRY_SWEEP_DELETED)
    return result
  }

  /**
   * 06:00 UTC (03:00 BRT): audita eventos válidos (PENDING/SENDING) com mais de
   * 14 dias sem excluí-los por idade, impedindo perda silenciosa de dados.
   */
  async purgeOldEvents(): Promise<CleanupRunResult> {
    let pending = 0
    let sending = 0
    const acquired = await withDistributedLock({
      lockKey: OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_RETENTION,
      ttlMs: this.LOCK_TTL_MS,
      work: async () => {
        const cutoff = new Date(Date.now() - ms(`${OUTBOX_CONSTANTS.RETENTION.DAYS}d`))
        const res = await this.outboxRepository.countValidOlderThan(cutoff)
        if (isErr(res)) throw res.error
        pending = res.value.pending
        sending = res.value.sending
      },
    })

    if (pending + sending > 0) {
      logger.warn(
        { pending, sending, days: OUTBOX_CONSTANTS.RETENTION.DAYS },
        OUTBOX_LOGS.RETENTION_PURGED_NON_TERMINAL,
      )
    }

    return { acquired, completed: acquired, deleted: 0, batches: 0, continued: false }
  }

  async purgeFailedEvents(customCutoff?: Date, options: CleanupRunOptions = {}): Promise<CleanupRunResult> {
    const cutoff =
      customCutoff ?? options.cutoff ?? new Date(Date.now() - ms(`${OUTBOX_CONSTANTS.RETENTION.FAILED_DAYS}d`))
    const result = await this.runIncrementalDelete({
      operation: 'failed_purge',
      lockKey: OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_FAILED_PURGE,
      continuationJobName: QUEUE.JOBS.FAILED_JOBS_CONTINUATION,
      continuationPrefix: 'cleanup-failed',
      cutoff,
      options,
      deleteBatch: (size) => this.outboxRepository.deleteFailedOlderThan(cutoff, size),
    })

    if (result.deleted > 0)
      logger.info({ deleted: result.deleted, completed: result.completed }, OUTBOX_LOGS.FAILED_PURGED)
    return result
  }

  private async runIncrementalDelete(params: IncrementalDeleteParams): Promise<CleanupRunResult> {
    const state = { deleted: 0, batches: 0, hasMore: false }
    const runtime = resolveDeleteRuntime(params.options)

    const acquired = await withDistributedLock({
      lockKey: params.lockKey,
      ttlMs: this.LOCK_TTL_MS,
      work: async (renew) => {
        const hasMore = await this.executeDeleteLoop(params, runtime, state, renew)
        Object.assign(state, { hasMore })
      },
    })

    if (!acquired) return { acquired: false, completed: false, deleted: 0, batches: 0, continued: false }
    if (state.hasMore) await this.enqueueContinuation(params, runtime.randomFn)

    return {
      acquired: true,
      completed: !state.hasMore,
      deleted: state.deleted,
      batches: state.batches,
      continued: state.hasMore,
    }
  }

  private async executeDeleteLoop(
    params: IncrementalDeleteParams,
    runtime: DeleteLoopRuntime,
    state: { deleted: number; batches: number },
    renew: () => Promise<void>,
  ): Promise<boolean> {
    const startedAt = runtime.monotonic()
    let hasMore = true

    while (hasMore) {
      if (state.batches > 0 && runtime.monotonic() - startedAt >= runtime.budgetMs) return true
      hasMore = await this.deleteOneBatch(params, runtime.batchSize, state, renew)
      if (hasMore && (await this.shouldStopAfterPause(startedAt, runtime))) return true
    }
    return false
  }

  private async deleteOneBatch(
    params: IncrementalDeleteParams,
    batchSize: number,
    state: { deleted: number; batches: number },
    renew: () => Promise<void>,
  ): Promise<boolean> {
    await renew()
    const res = await params.deleteBatch(batchSize)
    if (isErr(res)) throw res.error

    state.batches += 1
    const { deleted, hasMore } = res.value
    state.deleted += deleted
    collectMetricsOutboxCleanupBatches?.inc({ operation: params.operation })
    if (deleted > 0) {
      collectMetricsOutboxMaintenanceDeleted?.inc({ operation: params.operation }, deleted)
      params.onDeleted?.(deleted)
    }
    return hasMore
  }

  private async shouldStopAfterPause(startedAt: number, runtime: DeleteLoopRuntime): Promise<boolean> {
    if (runtime.pauseMs <= 0) return false
    const pause = jitteredDelayMs(runtime.pauseMs, OUTBOX_CONSTANTS.RETENTION.PAUSE_JITTER, runtime.randomFn)
    if (runtime.monotonic() - startedAt + pause >= runtime.budgetMs) return true
    await runtime.sleepFn(pause)
    return false
  }

  private async enqueueContinuation(
    params: {
      operation: string
      continuationJobName: string
      continuationPrefix: string
      cutoff: Date
      options: CleanupRunOptions
    },
    randomFn: () => number,
  ): Promise<void> {
    const roundId = params.options.roundId ?? formatRoundId(params.cutoff)
    const nextSeq = (params.options.sequence ?? 0) + 1
    const jobId = `${params.continuationPrefix}-${roundId}-${nextSeq}`
    const delayMs = jitteredDelayMs(
      OUTBOX_CONSTANTS.RETENTION.CONTINUATION_DELAY_MS,
      OUTBOX_CONSTANTS.RETENTION.PAUSE_JITTER,
      randomFn,
    )
    const schedule = params.options.scheduleContinuation ?? enqueueMaintenanceContinuation
    await schedule(
      params.continuationJobName,
      jobId,
      { cutoffIso: params.cutoff.toISOString(), roundId, sequence: nextSeq },
      delayMs,
    )
    collectMetricsOutboxCleanupContinuations?.inc({ operation: params.operation })
  }
}
