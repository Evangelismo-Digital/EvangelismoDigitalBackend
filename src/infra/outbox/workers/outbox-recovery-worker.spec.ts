import { describe, it, expect, vi, beforeEach } from 'vitest'

const {
  mockWorkerCtor,
  mockQueueCtor,
  mockRedisGet,
  mockRedisSet,
  mockRedisDel,
  mockMailQueue,
  mockDispatchQueue,
  mockRunCycle,
} = vi.hoisted(() => ({
  mockWorkerCtor: vi.fn(),
  mockQueueCtor: vi.fn(),
  mockRedisGet: vi.fn(),
  mockRedisSet: vi.fn(),
  mockRedisDel: vi.fn(),
  mockMailQueue: {
    getJobCounts: vi.fn(),
    isPaused: vi.fn(),
    getJobs: vi.fn(),
    getJob: vi.fn(),
  },
  mockDispatchQueue: {
    getJob: vi.fn(),
  },
  mockRunCycle: vi.fn(),
}))

let capturedRecoveryDeps: {
  queueInspector: {
    inspectMailQueue(): Promise<unknown>
    hasLiveJob(id: string): Promise<string>
    getIdempotencyStatus(id: string): Promise<string>
  }
  pacing: {
    tryAcquireSlot(ttl: number): Promise<string>
    sleep(ms: number): Promise<void>
  }
  cursorStore: {
    get(cls: 'pending' | 'stuck'): Promise<number | undefined>
    set(cls: 'pending' | 'stuck', lastId: number | undefined): Promise<void>
  }
} | null = null

let capturedWorkerProcessor: (() => Promise<void>) | null = null

vi.mock('bullmq', () => ({
  Worker: class {
    constructor(name: string, processor: () => Promise<void>, opts: unknown) {
      capturedWorkerProcessor = processor
      mockWorkerCtor(name, opts)
    }
    on = vi.fn()
  },
  Queue: class {
    on = vi.fn()
    close = vi.fn().mockResolvedValue(undefined)
    setGlobalConcurrency = vi.fn().mockResolvedValue(undefined)
    upsertJobScheduler = vi.fn().mockResolvedValue(undefined)
    constructor(name: string, opts: unknown) {
      mockQueueCtor(name, opts)
    }
  },
}))

vi.mock('@infra/redis/clients/clients', () => ({
  createWorkerConnection: () => ({ on: vi.fn() }),
  getRedisForQueue: () => ({ on: vi.fn() }),
  getRedisCache: () => ({ get: mockRedisGet, set: mockRedisSet, del: mockRedisDel }),
}))

vi.mock('@infra/redis/connections/redis-bullMQ-connection', () => ({ attachRedisLogger: vi.fn() }))
vi.mock('@infra/redis/connections/log-worker-errors', () => ({ logWorkerErrors: vi.fn() }))
vi.mock('@infra/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@infra/mail/queue/mail-queue', () => ({ getMailQueue: () => mockMailQueue }))
vi.mock('@infra/outbox/queue/outbox-dispatch-queue', () => ({ getOutboxDispatchQueue: () => mockDispatchQueue }))
vi.mock('@infra/outbox/jobs/outbox-recovery', () => ({
  OutboxRecoveryService: class {
    constructor(deps: typeof capturedRecoveryDeps) {
      capturedRecoveryDeps = deps
    }
    runCycle = mockRunCycle
  },
}))

import { startOutboxRecoveryWorker } from './outbox-recovery-worker'
import { startOutboxRecoveryScheduler } from '@infra/outbox/jobs/outbox-recovery-scheduler'
import { closeOutboxRecoveryQueue, getOutboxRecoveryQueue } from '@infra/outbox/queue/outbox-recovery-queue'
import { computeRecoveryBudget } from '@infra/outbox/jobs/outbox-recovery-backpressure'
import { computeQuotaResumeAt } from '@infra/outbox/policies/outbox-retry-policy'
import { buildHttpDispatchError, buildHttpSentMessageInfo } from '@infra/mail/http-mail-helpers'
import type { IOutboxRepository } from '@infra/outbox/repositories/outbox-repository.interface'
import type { OutboxProcessor } from '@infra/outbox/jobs/outbox-processor'

describe('OutboxRecoveryWorker, scheduler, queue, and helpers', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    capturedRecoveryDeps = null
    capturedWorkerProcessor = null
    await closeOutboxRecoveryQueue()
  })

  it('wires worker adapters (queueInspector, pacing, cursorStore) and delegates job execution to runCycle', async () => {
    startOutboxRecoveryWorker({} as IOutboxRepository, {} as OutboxProcessor)
    expect(mockWorkerCtor).toHaveBeenCalledOnce()
    expect(capturedRecoveryDeps).not.toBeNull()

    await capturedWorkerProcessor?.()
    expect(mockRunCycle).toHaveBeenCalledOnce()

    const { queueInspector, pacing, cursorStore } = capturedRecoveryDeps!

    // inspectMailQueue healthy + error
    mockMailQueue.getJobCounts.mockResolvedValueOnce({ waiting: 12, prioritized: 3 })
    mockMailQueue.isPaused.mockResolvedValueOnce(false)
    mockMailQueue.getJobs.mockResolvedValueOnce([{ timestamp: Date.now() - 5_000 }])
    const healthySnap = await queueInspector.inspectMailQueue()
    expect(healthySnap).toMatchObject({ waitingCount: 15, isPaused: false, healthy: true })

    mockMailQueue.getJobCounts.mockRejectedValueOnce(new Error('redis down'))
    expect(await queueInspector.inspectMailQueue()).toEqual({
      waitingCount: 0,
      oldestReadyAgeMs: 0,
      isPaused: false,
      healthy: false,
    })

    // hasLiveJob: live, absent, unknown
    mockMailQueue.getJob.mockResolvedValueOnce({ getState: async () => 'active' })
    mockDispatchQueue.getJob.mockResolvedValueOnce(null)
    expect(await queueInspector.hasLiveJob('ev-1')).toBe('live')

    mockMailQueue.getJob.mockResolvedValueOnce({ getState: async () => 'completed' })
    mockDispatchQueue.getJob.mockResolvedValueOnce(null)
    expect(await queueInspector.hasLiveJob('ev-2')).toBe('absent')

    mockMailQueue.getJob.mockRejectedValueOnce(new Error('timeout'))
    expect(await queueInspector.hasLiveJob('ev-3')).toBe('unknown')

    // getIdempotencyStatus: completed, processing, none, unknown
    mockRedisGet.mockResolvedValueOnce('completed')
    expect(await queueInspector.getIdempotencyStatus('ev-1')).toBe('completed')
    mockRedisGet.mockResolvedValueOnce('processing')
    expect(await queueInspector.getIdempotencyStatus('ev-1')).toBe('processing')
    mockRedisGet.mockResolvedValueOnce(null)
    expect(await queueInspector.getIdempotencyStatus('ev-1')).toBe('none')
    mockRedisGet.mockRejectedValueOnce(new Error('err'))
    expect(await queueInspector.getIdempotencyStatus('ev-1')).toBe('unknown')

    // pacing: acquired, busy, error, sleep
    mockRedisSet.mockResolvedValueOnce('OK')
    expect(await pacing.tryAcquireSlot(1500)).toBe('acquired')
    mockRedisSet.mockResolvedValueOnce(null)
    expect(await pacing.tryAcquireSlot(1500)).toBe('busy')
    mockRedisSet.mockRejectedValueOnce(new Error('err'))
    expect(await pacing.tryAcquireSlot(1500)).toBe('error')
    await pacing.sleep(1)

    // cursorStore: pending + stuck + del + error
    mockRedisGet.mockResolvedValueOnce('42')
    expect(await cursorStore.get('pending')).toBe(42)
    mockRedisGet.mockResolvedValueOnce('not-a-num')
    expect(await cursorStore.get('stuck')).toBeUndefined()
    mockRedisGet.mockRejectedValueOnce(new Error('err'))
    expect(await cursorStore.get('pending')).toBeUndefined()

    await cursorStore.set('pending', 99)
    expect(mockRedisSet).toHaveBeenCalled()
    await cursorStore.set('stuck', undefined)
    expect(mockRedisDel).toHaveBeenCalled()
    mockRedisSet.mockRejectedValueOnce(new Error('err'))
    await expect(cursorStore.set('pending', 100)).resolves.toBeUndefined()
  })

  it('configures outbox-recovery queue singleton, error listener, scheduler, and clean close', async () => {
    const q1 = getOutboxRecoveryQueue()
    const q2 = getOutboxRecoveryQueue()
    expect(q1).toBe(q2)
    expect(mockQueueCtor).toHaveBeenCalledOnce()

    // Trigger error handler registered on queue
    const errorCall = vi.mocked(q1.on).mock.calls.find(([ev]) => ev === 'error')
    ;(errorCall?.[1] as ((err: unknown) => void) | undefined)?.(new Error('queue glitch'))

    await startOutboxRecoveryScheduler(q1)
    expect(q1.setGlobalConcurrency).toHaveBeenCalledWith(1)
    expect(q1.upsertJobScheduler).toHaveBeenCalledOnce()

    await closeOutboxRecoveryQueue()
    expect(q1.close).toHaveBeenCalledOnce()
    // Second close is a safe no-op
    await closeOutboxRecoveryQueue()
  })

  it('covers all 5 backpressure tiers, quota resume midnight calculation, and HTTP mail helpers edge cases', async () => {
    expect(
      computeRecoveryBudget({ waitingCount: 0, oldestReadyAgeMs: 0, isPaused: true, healthy: true }).maxTotal,
    ).toBe(0)
    expect(
      computeRecoveryBudget({ waitingCount: 25, oldestReadyAgeMs: 45_000, isPaused: false, healthy: true }).maxTotal,
    ).toBe(10)
    expect(
      computeRecoveryBudget({ waitingCount: 150, oldestReadyAgeMs: 10_000, isPaused: false, healthy: true })
        .priorityOnly,
    ).toBe(true)
    expect(
      computeRecoveryBudget({ waitingCount: 250, oldestReadyAgeMs: 130_000, isPaused: false, healthy: true }).maxTotal,
    ).toBe(1)

    const now = new Date('2026-12-30T23:55:00.000Z')
    const midnightResume = computeQuotaResumeAt(now)
    expect(midnightResume.getTime()).toBeGreaterThanOrEqual(now.getTime() + 15 * 60_000)

    const futureDate = new Date(Date.now() + 120_000).toUTCString()
    const errWithDate = await buildHttpDispatchError(
      'Brevo',
      new Response(JSON.stringify({ code: 'rate_limit' }), {
        status: 429,
        headers: { 'retry-after': futureDate },
      }),
    )
    expect(errWithDate.retryAfterMs).toBeGreaterThan(0)

    const errBadBody = await buildHttpDispatchError(
      'Brevo',
      new Response('not-json', { status: 502, headers: { 'retry-after': 'not-a-date' } }),
    )
    expect(errBadBody.retryAfterMs).toBeUndefined()

    const infoNoJson = await buildHttpSentMessageInfo(
      'Brevo',
      new Response('ok', { status: 201 }),
      'a@b.com',
      'c@d.com',
    )
    expect(infoNoJson.messageId).toBe('')
  })
})
