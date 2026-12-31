import { vi, describe, it, expect, beforeEach } from 'vitest'

vi.mock('@infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const mockGetOutboxRecoveryQueue = vi.fn()

vi.mock('@infra/outbox/queue/outbox-recovery-queue', () => ({
  getOutboxRecoveryQueue: () => mockGetOutboxRecoveryQueue(),
}))

import { startOutboxRecoveryScheduler } from './outbox-recovery-scheduler'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { WORKER_CONSTANTS } from '@common/messages/constants/workers/workers'
import { logger } from '@infra/logger'
import type { Queue } from 'bullmq'
import type { OutboxRecoveryJobData } from '@infra/outbox/queue/outbox-recovery-queue'

function makeQueue() {
  return {
    setGlobalConcurrency: vi.fn().mockResolvedValue(undefined),
    upsertJobScheduler: vi.fn().mockResolvedValue(undefined),
  } as unknown as Queue<OutboxRecoveryJobData>
}

describe('startOutboxRecoveryScheduler', () => {
  let queue: ReturnType<typeof makeQueue>

  beforeEach(() => {
    vi.clearAllMocks()
    queue = makeQueue()
  })

  it('sets global concurrency, upserts scheduler with exact repeat/job options, and logs confirmation', async () => {
    await startOutboxRecoveryScheduler(queue)

    expect(queue.setGlobalConcurrency).toHaveBeenCalledOnce()
    expect(queue.setGlobalConcurrency).toHaveBeenCalledWith(WORKER_CONSTANTS.OUTBOX_RECOVERY.GLOBAL_CONCURRENCY_LIMIT)

    expect(queue.upsertJobScheduler).toHaveBeenCalledOnce()
    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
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

    expect(logger.info).toHaveBeenCalledOnce()
    expect(logger.info).toHaveBeenCalledWith(
      'Agendador dedicado de recuperação da Outbox configurado (30s, concorrência global 1).',
    )
  })

  it('uses the shared recovery queue when no queue argument is provided', async () => {
    mockGetOutboxRecoveryQueue.mockReturnValue(queue)

    await startOutboxRecoveryScheduler()

    expect(mockGetOutboxRecoveryQueue).toHaveBeenCalledOnce()
    expect(queue.setGlobalConcurrency).toHaveBeenCalledOnce()
    expect(queue.upsertJobScheduler).toHaveBeenCalledOnce()
  })

  it('propagates errors from upsertJobScheduler without logging success', async () => {
    const boom = new Error('redis down')
    vi.mocked(queue.upsertJobScheduler).mockRejectedValueOnce(boom)

    await expect(startOutboxRecoveryScheduler(queue)).rejects.toThrow(boom)
    expect(logger.info).not.toHaveBeenCalled()
  })
})
