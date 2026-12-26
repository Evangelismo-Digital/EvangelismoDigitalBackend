import { Job, Worker } from 'bullmq'
import { env } from '@config/env/index'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { WORKER_CONSTANTS } from '@common/messages/constants/workers/workers'
import { createWorkerConnection } from '@infra/redis/clients/clients'
import { logWorkerErrors } from '@infra/redis/connections/log-worker-errors'
import { attachRedisLogger } from '@infra/redis/connections/redis-bullMQ-connection'
import { logger } from '@infra/logger'
import type { SyncOutcome } from '@modules/marketing/services/sync-marketing-signup.service'
import type { MarketingSignupJobData } from './marketing-signup-queue'

export interface MarketingSignupWorkerDeps {
  useCase: { execute(publicId: string): Promise<SyncOutcome> }
  /** Stops all workers from picking jobs up for this long. */
  hold: (ms: number) => Promise<void>
  /** The queue ran dry: ring for whatever is still due in Postgres. */
  refill: () => Promise<void>
}

/**
 * One try per job. Whatever happens is recorded on the signup itself, which also
 * decides when to try again, so every job completes. The exception is a database
 * failure: the job fails and the sweep rings again.
 */
export function createMarketingSignupJobProcessor({ useCase, hold }: MarketingSignupWorkerDeps) {
  return async (job: Job<MarketingSignupJobData>): Promise<void> => {
    const outcome = await useCase.execute(job.data.publicId)
    logger.debug({ jobId: job.id, signupId: job.data.publicId, outcome }, 'Job marketing-signup concluído')

    if (outcome.kind === 'paused' && outcome.remainingMs !== null) await hold(outcome.remainingMs)
    if (outcome.kind === 'store_error') throw new Error('marketing signup store unavailable')
  }
}

export function startMarketingSignupWorker(deps: MarketingSignupWorkerDeps): Worker<MarketingSignupJobData> {
  const connection = createWorkerConnection()
  attachRedisLogger(connection, 'MarketingSignupWorker')

  const worker = new Worker<MarketingSignupJobData>(
    QUEUE.NAMES.MARKETING_SIGNUP,
    createMarketingSignupJobProcessor(deps),
    {
      connection,
      // The limit that matters is the queue's, shared by all workers; this only lets one worker reach it.
      concurrency: env.MARKETING_SIGNUP_GLOBAL_CONCURRENCY,
      lockDuration: WORKER_CONSTANTS.MARKETING_SIGNUP.LOCK_DURATION_MS,
      stalledInterval: WORKER_CONSTANTS.MARKETING_SIGNUP.STALLED_INTERVAL_MS,
    },
  )

  logWorkerErrors(worker, 'MarketingSignupWorker')
  refillWhenDrained(worker, deps.refill)

  return worker
}

/** Not after a failed job: a signup whose row cannot be read would be rung again forever. */
function refillWhenDrained(worker: Worker<MarketingSignupJobData>, refill: () => Promise<void>): void {
  let lastJobFailed = false
  worker.on('completed', () => {
    lastJobFailed = false
  })
  worker.on('failed', () => {
    lastJobFailed = true
  })
  worker.on('drained', () => {
    if (lastJobFailed) return
    refill().catch((err: unknown) => {
      logger.warn({ err }, 'Falha ao reabastecer a fila de marketing; a varredura recupera')
    })
  })
}
