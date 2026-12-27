import { QUEUE } from '@common/messages/constants/queue/queue'
import { logger } from '@infra/logger'
import { getRedisForQueue } from '@infra/redis/clients/clients'
import { attachRedisLogger } from '@infra/redis/connections/redis-bullMQ-connection'
import { Queue } from 'bullmq'
import { IOutboxDispatchData } from '@infra/outbox/interfaces/outbox-dispatch-data.interface'
import { WORKER_CONSTANTS } from '@common/messages/constants/workers/workers'
import { WORKER_LOGS } from '@common/messages/constants/logs/worker'

let mailQueueInstance: Queue<IOutboxDispatchData> | null = null

export function getMailQueue(): Queue<IOutboxDispatchData> {
  if (!mailQueueInstance) {
    const redisForQueue = getRedisForQueue()

    attachRedisLogger(redisForQueue, QUEUE.NAMES.MAIL)

    mailQueueInstance = new Queue<IOutboxDispatchData>(QUEUE.NAMES.MAIL, {
      connection: redisForQueue,
      defaultJobOptions: {
        attempts: WORKER_CONSTANTS.QUEUE.JOB_ATTEMPTS,
        backoff: {
          type: WORKER_CONSTANTS.QUEUE.BACKOFF_TYPE,
          delay: WORKER_CONSTANTS.QUEUE.BACKOFF_DELAY_MS,
          jitter: WORKER_CONSTANTS.QUEUE.BACKOFF_JITTER,
        },
        // A job carries the event's id and the whole message. Kept after it ended, it would
        // make BullMQ ignore every later dispatch of that event (MAIL-01) and hold personal
        // data: Postgres keeps the events that failed for good.
        removeOnComplete: true,
        removeOnFail: true,
      },
    })

    mailQueueInstance.on('error', (err: unknown) => {
      logger.error({ err }, WORKER_LOGS.MAIL_QUEUE_ERROR)
    })
  }

  return mailQueueInstance
}
