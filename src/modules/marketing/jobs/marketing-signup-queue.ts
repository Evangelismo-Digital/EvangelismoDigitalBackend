import { Queue } from 'bullmq'
import { env } from '@config/env/index'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { logger } from '@infra/logger'
import { getRedisForQueue } from '@infra/redis/clients/clients'
import { attachRedisLogger } from '@infra/redis/connections/redis-bullMQ-connection'
import { collectMetricsMarketingSignupEnqueue } from '@infra/metrics/marketing-metrics'
import type { DueSignup } from '@modules/marketing/repositories/marketing-consent-repository.interface'

/**
 * The doorbell of the marketing worker. Postgres holds every signup, its state and
 * its tries; a job only says "look at this one", so losing jobs loses nothing and
 * BullMQ never retries by itself (`attempts: 1`).
 *
 * The queue also holds the limits shared by all workers: how many signups run at
 * once and how many start per second. More workers never means more load.
 */
export interface MarketingSignupJobData {
  readonly publicId: string
}

/** Ringing never holds the caller longer than this; the sweep covers anything lost. */
export const RING_TIMEOUT_MS = 2_000
const ONE_SECOND = 1_000

let queueInstance: Queue<MarketingSignupJobData> | null = null

/**
 * One job per signup and due time, so ringing twice for the same try queues one job.
 * `_`, never `:` — BullMQ rejects custom ids containing a colon (see
 * marketing-signup-never-enqueued.regression.spec.ts).
 */
export function marketingSignupJobId({ publicId, nextAttemptAt }: DueSignup): string {
  return `${publicId}_${nextAttemptAt.getTime()}`
}

export function getMarketingSignupQueue(): Queue<MarketingSignupJobData> {
  if (!queueInstance) {
    const connection = getRedisForQueue()
    attachRedisLogger(connection, QUEUE.NAMES.MARKETING_SIGNUP)

    queueInstance = new Queue<MarketingSignupJobData>(QUEUE.NAMES.MARKETING_SIGNUP, {
      connection,
      // Failed jobs are removed too: BullMQ ignores an add whose id it still holds,
      // so a kept one would stop the sweep from ever ringing for that signup again.
      defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: true },
    })

    queueInstance.on('error', (err: unknown) => {
      logger.error({ err }, 'Erro na fila marketing-signup')
    })
  }

  return queueInstance
}

/** Asks a worker to look at this signup when it is due. Never throws; `false` = the sweep will ring later. */
export async function ringMarketingWorker(signup: DueSignup): Promise<boolean> {
  const delay = Math.max(0, signup.nextAttemptAt.getTime() - Date.now())

  try {
    await withTimeout(
      getMarketingSignupQueue().add(
        QUEUE.JOBS.MARKETING_SIGNUP,
        { publicId: signup.publicId },
        { jobId: marketingSignupJobId(signup), delay },
      ),
    )
    collectMetricsMarketingSignupEnqueue?.inc({ result: 'enqueued' })
    return true
  } catch (err) {
    collectMetricsMarketingSignupEnqueue?.inc({ result: 'failed' })
    logger.warn({ err, signupId: signup.publicId }, 'Falha ao avisar o worker de marketing; a varredura recupera')
    return false
  }
}

/** Sets the limits shared by all workers. Repeated often, because a Redis restart forgets them. */
export async function applyMarketingQueueLimits(): Promise<void> {
  const queue = getMarketingSignupQueue()
  await queue.setGlobalConcurrency(env.MARKETING_SIGNUP_GLOBAL_CONCURRENCY)
  await queue.setGlobalRateLimit(env.MARKETING_SIGNUP_MAX_PER_SECOND, ONE_SECOND)
}

/** While the queue is paused, stops every worker from even picking jobs up. */
export async function holdMarketingQueue(ms: number): Promise<void> {
  await getMarketingSignupQueue().rateLimit(Math.ceil(ms))
}

export async function unholdMarketingQueue(): Promise<void> {
  await getMarketingSignupQueue().removeRateLimitKey()
}

export async function countWaitingMarketingJobs(): Promise<number> {
  return getMarketingSignupQueue().getWaitingCount()
}

export async function closeMarketingSignupQueue(): Promise<void> {
  if (queueInstance) {
    const queue = queueInstance
    queueInstance = null
    await queue.close()
  }
}

async function withTimeout<T>(operation: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('marketing-signup ring timed out'))
    }, RING_TIMEOUT_MS)
  })

  try {
    return await Promise.race([operation, timeout])
  } finally {
    clearTimeout(timer)
  }
}
