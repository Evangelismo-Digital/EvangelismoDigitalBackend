import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

const { queue, mockQueueConstructor, REDIS, metric, metrics } = vi.hoisted(() => {
  const metric = { inc: vi.fn() }
  return {
    queue: {
      add: vi.fn(),
      on: vi.fn(),
      close: vi.fn(),
      setGlobalConcurrency: vi.fn(),
      setGlobalRateLimit: vi.fn(),
      rateLimit: vi.fn(),
      removeRateLimitKey: vi.fn(),
      getWaitingCount: vi.fn(),
    },
    mockQueueConstructor: vi.fn(),
    REDIS: { id: 'redis' },
    metric,
    // Switched to null by one test: that is what METRICS_ENABLED=false exports.
    metrics: { collectMetricsMarketingSignupEnqueue: metric as typeof metric | null },
  }
})

vi.mock('bullmq', () => ({
  Queue: class {
    constructor(name: string, opts: unknown) {
      mockQueueConstructor(name, opts)
      Object.assign(this, queue)
    }
  },
}))
vi.mock('@infra/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@infra/redis/clients/clients', () => ({ getRedisForQueue: () => REDIS }))
vi.mock('@infra/redis/connections/redis-bullMQ-connection', () => ({ attachRedisLogger: vi.fn() }))
vi.mock('@config/env/index', () => ({
  env: { MARKETING_SIGNUP_GLOBAL_CONCURRENCY: 3, MARKETING_SIGNUP_MAX_PER_SECOND: 7 },
}))
vi.mock('@infra/metrics/marketing-metrics', () => ({
  get collectMetricsMarketingSignupEnqueue() {
    return metrics.collectMetricsMarketingSignupEnqueue
  },
}))

import { logger } from '@infra/logger'
import { attachRedisLogger } from '@infra/redis/connections/redis-bullMQ-connection'

const NOW = Date.parse('2026-12-26T12:00:00Z')
const PUBLIC_ID = '01940000-0000-7000-8000-000000000001'
const due = (inMs: number) => ({ publicId: PUBLIC_ID, nextAttemptAt: new Date(NOW + inMs) })

async function load() {
  vi.resetModules()
  return import('./marketing-signup-queue.js')
}

describe('marketing-signup queue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ now: NOW })
    queue.add.mockResolvedValue({ id: 'job' })
    metrics.collectMetricsMarketingSignupEnqueue = metric
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('never retries, and keeps no finished job: a kept id would block ringing for the same signup again', async () => {
    const { getMarketingSignupQueue } = await load()

    expect(getMarketingSignupQueue()).toBe(getMarketingSignupQueue())

    expect(mockQueueConstructor).toHaveBeenCalledExactlyOnceWith('marketing-signup-queue', {
      connection: REDIS,
      defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: true },
    })
    expect(attachRedisLogger).toHaveBeenCalledExactlyOnceWith(REDIS, 'marketing-signup-queue')
  })

  it('logs queue-level errors instead of leaving them unhandled', async () => {
    const { getMarketingSignupQueue } = await load()
    getMarketingSignupQueue()
    const failure = new Error('connection reset')

    const [event, handler] = queue.on.mock.calls[0] as [string, (err: unknown) => void]
    expect(event).toBe('error')
    handler(failure)

    expect(logger.error).toHaveBeenCalledExactlyOnceWith({ err: failure }, 'Erro na fila marketing-signup')
  })

  it('closes once, does nothing when never opened, and opens afresh afterwards', async () => {
    const { getMarketingSignupQueue, closeMarketingSignupQueue } = await load()
    await closeMarketingSignupQueue()
    expect(queue.close).not.toHaveBeenCalled()

    getMarketingSignupQueue()
    await closeMarketingSignupQueue()
    await closeMarketingSignupQueue()
    expect(queue.close).toHaveBeenCalledTimes(1)

    getMarketingSignupQueue()
    expect(mockQueueConstructor).toHaveBeenCalledTimes(2)
  })

  describe('ringing the worker', () => {
    it.each([
      ['at once when the signup is due', 0, 0],
      ['at once when it is overdue', -60_000, 0],
      ['when it becomes due', 30_000, 30_000],
    ])('sends only the id, %s', async (_label, inMs, delay) => {
      const { ringMarketingWorker } = await load()

      expect(await ringMarketingWorker(due(inMs))).toBe(true)

      expect(queue.add).toHaveBeenCalledExactlyOnceWith(
        'marketing-signup',
        { publicId: PUBLIC_ID },
        { jobId: `${PUBLIC_ID}_${NOW + inMs}`, delay },
      )
      expect(metric.inc).toHaveBeenCalledExactlyOnceWith({ result: 'enqueued' })
      expect(vi.getTimerCount()).toBe(0)
    })

    it('survives a Redis failure, counting it and logging only the id', async () => {
      const failure = new Error('redis down')
      queue.add.mockRejectedValueOnce(failure)
      const { ringMarketingWorker } = await load()

      expect(await ringMarketingWorker(due(0))).toBe(false)

      expect(metric.inc).toHaveBeenCalledExactlyOnceWith({ result: 'failed' })
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        { err: failure, signupId: PUBLIC_ID },
        'Falha ao avisar o worker de marketing; a varredura recupera',
      )
    })

    it('gives up on a stalled Redis after 2 seconds', async () => {
      queue.add.mockReturnValueOnce(new Promise(() => {}))
      const { ringMarketingWorker } = await load()
      const done = vi.fn()

      void ringMarketingWorker(due(0)).then(done)
      await vi.advanceTimersByTimeAsync(1_999)
      expect(done).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)

      expect(done).toHaveBeenCalledExactlyOnceWith(false)
      expect(vi.mocked(logger.warn).mock.calls[0][0]).toMatchObject({
        err: { message: 'marketing-signup ring timed out' },
      })
    })

    it('works the same with metrics switched off', async () => {
      metrics.collectMetricsMarketingSignupEnqueue = null
      const { ringMarketingWorker } = await load()

      expect(await ringMarketingWorker(due(0))).toBe(true)
      queue.add.mockRejectedValueOnce(new Error('redis down'))
      expect(await ringMarketingWorker(due(0))).toBe(false)
    })
  })

  describe('the limits shared by all workers', () => {
    it('come from the settings, per second', async () => {
      const { applyMarketingQueueLimits } = await load()

      await applyMarketingQueueLimits()

      expect(queue.setGlobalConcurrency).toHaveBeenCalledExactlyOnceWith(3)
      expect(queue.setGlobalRateLimit).toHaveBeenCalledExactlyOnceWith(7, 1_000)
    })

    it('can hold every worker for a while, and let them go', async () => {
      const { holdMarketingQueue, unholdMarketingQueue } = await load()

      // Redis only accepts whole milliseconds.
      await holdMarketingQueue(1_234.5)
      expect(queue.rateLimit).toHaveBeenCalledExactlyOnceWith(1_235)

      await unholdMarketingQueue()
      expect(queue.removeRateLimitKey).toHaveBeenCalledTimes(1)
    })

    it('counts the jobs waiting', async () => {
      queue.getWaitingCount.mockResolvedValueOnce(42)
      const { countWaitingMarketingJobs } = await load()

      expect(await countWaitingMarketingJobs()).toBe(42)
    })
  })
})
