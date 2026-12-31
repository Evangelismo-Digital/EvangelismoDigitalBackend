import { Queue } from 'bullmq'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { WORKER_CONSTANTS } from '@common/messages/constants/workers/workers'
import { getRedisForQueue } from '@infra/redis/clients/clients'
import { attachRedisLogger } from '@infra/redis/connections/redis-bullMQ-connection'
import { logger } from '@infra/logger'

export type OutboxRecoveryJobData = Record<string, never>

let outboxRecoveryQueueInstance: Queue<OutboxRecoveryJobData> | null = null

export function getOutboxRecoveryQueue(): Queue<OutboxRecoveryJobData> {
  if (!outboxRecoveryQueueInstance) {
    const redisForQueue = getRedisForQueue()
    attachRedisLogger(redisForQueue, QUEUE.NAMES.OUTBOX_RECOVERY)

    outboxRecoveryQueueInstance = new Queue<OutboxRecoveryJobData>(QUEUE.NAMES.OUTBOX_RECOVERY, {
      connection: redisForQueue,
      defaultJobOptions: {
        attempts: WORKER_CONSTANTS.QUEUE.JOB_ATTEMPTS,
        backoff: {
          type: WORKER_CONSTANTS.QUEUE.BACKOFF_TYPE,
          delay: WORKER_CONSTANTS.QUEUE.BACKOFF_DELAY_MS,
          jitter: OUTBOX_CONSTANTS.RECOVERY.JITTER,
        },
        removeOnComplete: true,
        removeOnFail: true,
      },
    })

    outboxRecoveryQueueInstance.on('error', (err: unknown) => {
      logger.error({ err }, 'Erro interno na fila outbox-recovery-queue')
    })
  }

  return outboxRecoveryQueueInstance
}

export async function closeOutboxRecoveryQueue(): Promise<void> {
  if (outboxRecoveryQueueInstance) {
    const queue = outboxRecoveryQueueInstance
    outboxRecoveryQueueInstance = null
    await queue.close()
  }
}
