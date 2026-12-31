import { vi, describe, it, expect, beforeEach } from 'vitest'

const mockQueueConstructor = vi.fn()
const mockQueueClose = vi.fn()
const mockOn = vi.fn()

vi.mock('bullmq', () => ({
  Queue: class {
    on = mockOn
    close = mockQueueClose
    constructor(name: string, opts: unknown) {
      mockQueueConstructor(name, opts)
    }
  },
}))

vi.mock('@infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const mockRedis = { id: 'redis-fila-outbox-recovery' }
const mockGetRedisForQueue = vi.fn(() => mockRedis)
const mockAttachRedisLogger = vi.fn()

vi.mock('@infra/redis/clients/clients', () => ({
  getRedisForQueue: () => mockGetRedisForQueue(),
}))

vi.mock('@infra/redis/connections/redis-bullMQ-connection', () => ({
  attachRedisLogger: (...args: unknown[]) => mockAttachRedisLogger(...args),
}))

import { QUEUE } from '@common/messages/constants/queue/queue'
import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { WORKER_CONSTANTS } from '@common/messages/constants/workers/workers'
import { logger } from '@infra/logger'

async function loadModule() {
  vi.resetModules()
  return import('./outbox-recovery-queue.js')
}

describe('outbox-recovery-queue', () => {
  let getOutboxRecoveryQueue: (typeof import('./outbox-recovery-queue.js'))['getOutboxRecoveryQueue']
  let closeOutboxRecoveryQueue: (typeof import('./outbox-recovery-queue.js'))['closeOutboxRecoveryQueue']

  beforeEach(async () => {
    vi.clearAllMocks()
    ;({ getOutboxRecoveryQueue, closeOutboxRecoveryQueue } = await loadModule())
  })

  describe('getOutboxRecoveryQueue', () => {
    it('attaches Redis logger and constructs Queue with exact options', () => {
      getOutboxRecoveryQueue()

      expect(mockGetRedisForQueue).toHaveBeenCalledOnce()
      expect(mockAttachRedisLogger).toHaveBeenCalledOnce()
      expect(mockAttachRedisLogger).toHaveBeenCalledWith(mockRedis, QUEUE.NAMES.OUTBOX_RECOVERY)
      expect(mockQueueConstructor).toHaveBeenCalledOnce()
      expect(mockQueueConstructor).toHaveBeenCalledWith(QUEUE.NAMES.OUTBOX_RECOVERY, {
        connection: mockRedis,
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
    })

    it('registers an error listener that logs the error with exact message', () => {
      getOutboxRecoveryQueue()

      expect(mockOn).toHaveBeenCalledOnce()
      expect(mockOn).toHaveBeenCalledWith('error', expect.any(Function))

      const [, errorHandler] = mockOn.mock.calls[0] as [string, (err: unknown) => void]
      const queueError = new Error('redis timeout')
      errorHandler(queueError)

      expect(logger.error).toHaveBeenCalledOnce()
      expect(logger.error).toHaveBeenCalledWith({ err: queueError }, 'Erro interno na fila outbox-recovery-queue')
    })

    it('returns the same singleton instance across multiple calls', () => {
      const q1 = getOutboxRecoveryQueue()
      const q2 = getOutboxRecoveryQueue()

      expect(q1).toBe(q2)
      expect(mockQueueConstructor).toHaveBeenCalledOnce()
      expect(mockAttachRedisLogger).toHaveBeenCalledOnce()
    })
  })

  describe('closeOutboxRecoveryQueue', () => {
    it('closes the active queue and resets the singleton so a new instance can be created', async () => {
      const first = getOutboxRecoveryQueue()
      mockQueueClose.mockResolvedValueOnce(undefined)

      await closeOutboxRecoveryQueue()

      expect(mockQueueClose).toHaveBeenCalledOnce()

      const second = getOutboxRecoveryQueue()
      expect(second).not.toBe(first)
      expect(mockQueueConstructor).toHaveBeenCalledTimes(2)
    })

    it('is a no-op when the queue was never instantiated', async () => {
      await expect(closeOutboxRecoveryQueue()).resolves.toBeUndefined()
      expect(mockQueueClose).not.toHaveBeenCalled()
    })
  })
})
