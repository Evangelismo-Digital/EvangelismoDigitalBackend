import { vi, describe, it, expect, beforeEach } from 'vitest'

const mockQueueConstructor = vi.fn()
const mockQueueAdd = vi.fn()
const mockQueueClose = vi.fn()
const mockOn = vi.fn()

vi.mock('bullmq', () => ({
  Queue: class {
    on = mockOn
    add = mockQueueAdd
    close = mockQueueClose
    constructor(name: string, opts: unknown) {
      mockQueueConstructor(name, opts)
    }
  },
}))

vi.mock('@infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const mockRedis = { id: 'redis-fila-outbox-dispatch' }
const mockGetRedisForQueue = vi.fn(() => mockRedis)
const mockAttachRedisLogger = vi.fn()

vi.mock('@infra/redis/clients/clients', () => ({
  getRedisForQueue: () => mockGetRedisForQueue(),
}))

vi.mock('@infra/redis/connections/redis-bullMQ-connection', () => ({
  attachRedisLogger: (...args: unknown[]) => mockAttachRedisLogger(...args),
}))

const mockMetricInc = vi.fn()
const mockMetricFailInc = vi.fn()

vi.mock('@infra/metrics/outbox-metrics', () => ({
  collectMetricsOutboxDispatchEnqueued: { inc: () => mockMetricInc() },
  collectMetricsOutboxDispatchEnqueueFailed: { inc: () => mockMetricFailInc() },
}))

import { QUEUE } from '@common/messages/constants/queue/queue'
import { anOutboxEvent } from '../../../testing/an-outbox-event'
import { logger } from '@infra/logger'

async function loadModule() {
  vi.resetModules()
  return import('./outbox-dispatch-queue.js')
}

describe('outbox-dispatch-queue', () => {
  let getOutboxDispatchQueue: (typeof import('./outbox-dispatch-queue.js'))['getOutboxDispatchQueue']
  let enqueueOutboxDispatch: (typeof import('./outbox-dispatch-queue.js'))['enqueueOutboxDispatch']
  let closeOutboxDispatchQueue: (typeof import('./outbox-dispatch-queue.js'))['closeOutboxDispatchQueue']

  // A whole event, as the callers pass it: none of its personal data may reach Redis.
  const fakeEvent = anOutboxEvent({ publicId: 'evt-cas-123' })

  beforeEach(async () => {
    vi.clearAllMocks()
    ;({ getOutboxDispatchQueue, enqueueOutboxDispatch, closeOutboxDispatchQueue } = await loadModule())
  })

  describe('getOutboxDispatchQueue', () => {
    it('cria a fila com nome correto e conexão compartilhada', () => {
      getOutboxDispatchQueue()

      const [name, opts] = mockQueueConstructor.mock.calls[0] as [string, { connection: unknown }]
      expect(name).toBe(QUEUE.NAMES.OUTBOX_DISPATCH)
      expect(opts.connection).toBe(mockRedis)
    })

    it('aplica política de tentativas, backoff exponencial e removeOnComplete/removeOnFail', () => {
      getOutboxDispatchQueue()

      const [, opts] = mockQueueConstructor.mock.calls[0] as [string, { defaultJobOptions: Record<string, unknown> }]
      expect(opts.defaultJobOptions).toEqual({
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 5000,
          jitter: 0.3,
        },
        removeOnComplete: true,
        removeOnFail: true,
      })
    })

    it('retorna a mesma instância quando chamado múltiplas vezes (singleton)', () => {
      const q1 = getOutboxDispatchQueue()
      const q2 = getOutboxDispatchQueue()

      expect(q1).toBe(q2)
      expect(mockQueueConstructor).toHaveBeenCalledOnce()
    })
  })

  describe('enqueueOutboxDispatch', () => {
    it('enfileira evento com jobId determinístico (publicId) para deduplicação e incrementa métrica', async () => {
      mockQueueAdd.mockResolvedValueOnce({})

      expect(await enqueueOutboxDispatch(fakeEvent)).toBe(true)

      expect(mockQueueAdd).toHaveBeenCalledExactlyOnceWith(
        QUEUE.JOBS.OUTBOX_DISPATCH,
        { publicId: fakeEvent.publicId },
        { jobId: fakeEvent.publicId },
      )
      expect(mockMetricInc).toHaveBeenCalledOnce()
      expect(mockMetricFailInc).not.toHaveBeenCalled()
    })

    it('trata falha de enfileiramento sem lançar exceção (fire-and-forget), loga aviso e incrementa métrica de falha', async () => {
      mockQueueAdd.mockRejectedValueOnce(new Error('Redis indisponível'))

      await expect(enqueueOutboxDispatch(fakeEvent)).resolves.toBe(false)

      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ publicId: fakeEvent.publicId }),
        expect.any(String),
      )
      expect(mockMetricFailInc).toHaveBeenCalledOnce()
      expect(mockMetricInc).not.toHaveBeenCalled()
    })

    it('desiste e conta a falha quando o Redis não responde, em vez de esperar para sempre', async () => {
      const timeout = new AbortController()
      vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timeout.signal)
      mockQueueAdd.mockReturnValueOnce(new Promise(() => undefined))

      const enqueued = enqueueOutboxDispatch(fakeEvent)
      timeout.abort()

      expect(await enqueued).toBe(false)
      expect(AbortSignal.timeout).toHaveBeenCalledExactlyOnceWith(2_000)
      expect(mockMetricFailInc).toHaveBeenCalledOnce()
    })
  })

  describe('closeOutboxDispatchQueue', () => {
    it('fecha a fila se foi instanciada', async () => {
      getOutboxDispatchQueue()
      mockQueueClose.mockResolvedValueOnce(undefined)

      await closeOutboxDispatchQueue()

      expect(mockQueueClose).toHaveBeenCalledOnce()
    })

    it('não falha se a fila não foi instanciada', async () => {
      await expect(closeOutboxDispatchQueue()).resolves.toBeUndefined()
      expect(mockQueueClose).not.toHaveBeenCalled()
    })
  })
})
