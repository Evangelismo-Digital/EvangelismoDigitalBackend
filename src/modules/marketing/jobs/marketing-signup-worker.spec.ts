import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Job, Worker } from 'bullmq'

const { mockWorkerConstructor, CONNECTION } = vi.hoisted(() => ({
  mockWorkerConstructor: vi.fn(),
  CONNECTION: { id: 'worker-redis' },
}))

vi.mock('bullmq', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  return {
    Worker: class extends Emitter {
      constructor(...args: unknown[]) {
        super()
        mockWorkerConstructor(...args)
      }
    },
  }
})
vi.mock('@infra/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@infra/redis/clients/clients', () => ({ createWorkerConnection: () => CONNECTION }))
vi.mock('@infra/redis/connections/redis-bullMQ-connection', () => ({ attachRedisLogger: vi.fn() }))
vi.mock('@config/env/index', () => ({ env: { MARKETING_SIGNUP_GLOBAL_CONCURRENCY: 3 } }))

import { logger } from '@infra/logger'
import { attachRedisLogger } from '@infra/redis/connections/redis-bullMQ-connection'
import type { SyncOutcome } from '@modules/marketing/services/sync-marketing-signup.service'
import { startMarketingSignupWorker } from './marketing-signup-worker'
import type { MarketingSignupJobData } from './marketing-signup-queue'

const PUBLIC_ID = '01940000-0000-7000-8000-000000000001'
const job = { id: 'job-1', data: { publicId: PUBLIC_ID } } as Job<MarketingSignupJobData>

function start(outcome: SyncOutcome = { kind: 'waiting' }) {
  const deps = {
    useCase: { execute: vi.fn(async () => outcome) },
    hold: vi.fn(async () => {}),
    refill: vi.fn(async () => {}),
  }
  const worker = startMarketingSignupWorker(deps) as Worker & EventEmitter
  const process = mockWorkerConstructor.mock.calls[0][1] as (job: Job<MarketingSignupJobData>) => Promise<void>
  return { ...deps, worker, process }
}

describe('marketing-signup worker', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('reads its queue on its own connection, with a lock short enough to free a dead worker’s place', () => {
    start()

    expect(attachRedisLogger).toHaveBeenCalledExactlyOnceWith(CONNECTION, 'MarketingSignupWorker')
    expect(mockWorkerConstructor).toHaveBeenCalledExactlyOnceWith('marketing-signup-queue', expect.any(Function), {
      connection: CONNECTION,
      concurrency: 3,
      lockDuration: 30_000,
      stalledInterval: 30_000,
    })
  })

  it.each<SyncOutcome>([
    { kind: 'finished', status: 'SUCCEEDED' },
    { kind: 'finished', status: 'DEAD' },
    { kind: 'waiting' },
    { kind: 'nothing_to_do' },
    { kind: 'disabled' },
    { kind: 'paused', remainingMs: null },
  ])('completes the job, holding nobody back: $kind $status', async (outcome) => {
    const { process, useCase, hold } = start(outcome)

    await expect(process(job)).resolves.toBeUndefined()

    expect(useCase.execute).toHaveBeenCalledExactlyOnceWith(PUBLIC_ID)
    expect(hold).not.toHaveBeenCalled()
    expect(logger.debug).toHaveBeenCalledExactlyOnceWith(
      { jobId: 'job-1', signupId: PUBLIC_ID, outcome },
      'Job marketing-signup concluído',
    )
  })

  it('holds every worker back while the queue is paused', async () => {
    const { process, hold } = start({ kind: 'paused', remainingMs: 60_000 })

    await expect(process(job)).resolves.toBeUndefined()

    expect(hold).toHaveBeenCalledExactlyOnceWith(60_000)
  })

  it('fails the job when the database does not answer, leaving it to the sweep', async () => {
    await expect(start({ kind: 'store_error' }).process(job)).rejects.toThrow('marketing signup store unavailable')
  })

  it('logs worker errors instead of leaving them unhandled', () => {
    const { worker } = start()
    const failure = new Error('could not renew lock')

    worker.emit('error', failure)

    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      { err: failure, worker: 'MarketingSignupWorker' },
      'Erro interno do worker',
    )
  })

  describe('when the queue runs dry', () => {
    it('refills it from the database', () => {
      const { worker, refill } = start()

      worker.emit('drained')

      expect(refill).toHaveBeenCalledTimes(1)
    })

    it('does not refill right after a failed job, which would ring for the same one forever', () => {
      const { worker, refill } = start()

      worker.emit('failed', job, new Error('store'), 'active')
      worker.emit('drained')
      expect(refill).not.toHaveBeenCalled()

      worker.emit('completed', job, undefined, 'active')
      worker.emit('drained')
      expect(refill).toHaveBeenCalledTimes(1)
    })

    it('survives a refill that fails', async () => {
      const { worker, refill } = start()
      const failure = new Error('db down')
      refill.mockRejectedValueOnce(failure)

      worker.emit('drained')

      await vi.waitFor(() => {
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
          { err: failure },
          'Falha ao reabastecer a fila de marketing; a varredura recupera',
        )
      })
    })
  })
})
