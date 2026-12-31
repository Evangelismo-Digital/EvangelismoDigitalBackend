import { Queue } from 'bullmq'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { WORKER_CONSTANTS } from '@common/messages/constants/workers/workers'
import { logger } from '@infra/logger'
import { getOutboxRecoveryQueue, OutboxRecoveryJobData } from '@infra/outbox/queue/outbox-recovery-queue'

export async function startOutboxRecoveryScheduler(
  queue: Queue<OutboxRecoveryJobData> = getOutboxRecoveryQueue(),
): Promise<void> {
  await queue.setGlobalConcurrency(WORKER_CONSTANTS.OUTBOX_RECOVERY.GLOBAL_CONCURRENCY_LIMIT)
  await queue.upsertJobScheduler(
    QUEUE.SCHEDULER_IDS.OUTBOX_RECOVERY,
    { every: OUTBOX_CONSTANTS.RECOVERY.EVERY_MS },
    {
      name: QUEUE.JOBS.OUTBOX_RECOVERY,
      data: {},
      opts: {
        attempts: WORKER_CONSTANTS.QUEUE.JOB_ATTEMPTS,
        backoff: {
          type: WORKER_CONSTANTS.QUEUE.BACKOFF_TYPE,
          delay: WORKER_CONSTANTS.QUEUE.BACKOFF_DELAY_MS,
          jitter: OUTBOX_CONSTANTS.RECOVERY.JITTER,
        },
        removeOnComplete: true,
        removeOnFail: true,
      },
    },
  )

  logger.info('Agendador dedicado de recuperação da Outbox configurado (30s, concorrência global 1).')
}
