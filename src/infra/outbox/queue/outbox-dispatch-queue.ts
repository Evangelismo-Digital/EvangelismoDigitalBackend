import { QUEUE } from '@common/messages/constants/queue/queue'
import { logger } from '@infra/logger'
import { getRedisForQueue } from '@infra/redis/clients/clients'
import { attachRedisLogger } from '@infra/redis/connections/redis-bullMQ-connection'
import { Queue } from 'bullmq'
import { IOutboxEventJobData } from '@infra/outbox/interfaces/outbox-event-job-data.interface'
import {
  collectMetricsOutboxDispatchEnqueued,
  collectMetricsOutboxDispatchEnqueueFailed,
} from '@infra/metrics/outbox-metrics'
import { WORKER_LOGS } from '@common/messages/constants/logs/worker'
import { WORKER_CONSTANTS } from '@common/messages/constants/workers/workers'
import { withEnqueueTimeout } from './enqueue-timeout'

let outboxDispatchQueueInstance: Queue<IOutboxEventJobData> | null = null

export function getOutboxDispatchQueue(): Queue<IOutboxEventJobData> {
  if (!outboxDispatchQueueInstance) {
    const redisForQueue = getRedisForQueue()

    attachRedisLogger(redisForQueue, QUEUE.NAMES.OUTBOX_DISPATCH)

    outboxDispatchQueueInstance = new Queue<IOutboxEventJobData>(QUEUE.NAMES.OUTBOX_DISPATCH, {
      connection: redisForQueue,
      defaultJobOptions: {
        attempts: WORKER_CONSTANTS.QUEUE.JOB_ATTEMPTS,
        backoff: {
          type: WORKER_CONSTANTS.QUEUE.BACKOFF_TYPE,
          delay: 5000,
          jitter: WORKER_CONSTANTS.QUEUE.BACKOFF_JITTER,
        },
        removeOnComplete: true,
        removeOnFail: true,
      },
    })

    outboxDispatchQueueInstance.on('error', (err: unknown) => {
      logger.error({ err }, WORKER_LOGS.OUTBOX_DISPATCH_QUEUE_ERROR)
    })
  }

  return outboxDispatchQueueInstance
}

/** Asks a worker to send this event now. Never throws; `false` = the recovery cycle will pick it up. */
export async function enqueueOutboxDispatch({ publicId }: IOutboxEventJobData): Promise<boolean> {
  try {
    await withEnqueueTimeout(
      getOutboxDispatchQueue().add(QUEUE.JOBS.OUTBOX_DISPATCH, { publicId }, { jobId: publicId }),
    )
    collectMetricsOutboxDispatchEnqueued?.inc()
    return true
  } catch (err) {
    collectMetricsOutboxDispatchEnqueueFailed?.inc()
    logger.warn({ err, publicId }, 'Falha ao enfileirar evento de outbox na fila outbox-dispatch')
    return false
  }
}

export async function closeOutboxDispatchQueue(): Promise<void> {
  if (outboxDispatchQueueInstance) {
    const queue = outboxDispatchQueueInstance
    outboxDispatchQueueInstance = null
    await queue.close()
  }
}
