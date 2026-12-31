import { vi, describe, it, expect, beforeEach } from 'vitest'

vi.mock('@infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const mockCaptureError = vi.fn()

vi.mock('@infra/sentry/capture', () => ({
  captureError: (...args: unknown[]) => mockCaptureError(...args),
}))

const mockRunsInc = vi.fn()
const mockFailuresInc = vi.fn()
const mockLastSuccessSet = vi.fn()

vi.mock('@infra/metrics/outbox-metrics', () => ({
  collectMetricsMaintenanceLastSuccess: { set: (...args: unknown[]) => mockLastSuccessSet(...args) },
  collectMetricsOutboxCronRuns: { inc: (...args: unknown[]) => mockRunsInc(...args) },
  collectMetricsOutboxCronFailures: { inc: (...args: unknown[]) => mockFailuresInc(...args) },
}))

const mockWorkerConstructor = vi.fn()
const mockWorkerOn = vi.fn()
const mockAttachRedisLogger = vi.fn()

vi.mock('@infra/redis/clients/clients', () => ({
  createWorkerConnection: vi.fn().mockReturnValue({}),
}))

vi.mock('@infra/redis/connections/redis-bullMQ-connection', () => ({
  attachRedisLogger: (...args: unknown[]) => mockAttachRedisLogger(...args),
}))

vi.mock('bullmq', async (importOriginal) => {
  const actual = await importOriginal<typeof import('bullmq')>()
  return {
    ...actual,
    Worker: class {
      constructor(name: string, processor: unknown, opts: unknown) {
        mockWorkerConstructor(name, processor, opts)
      }
      on = mockWorkerOn
    },
  }
})

import { createMaintenanceJobProcessor, startMaintenanceWorker, MaintenanceDeps } from './maintenance-worker'
import { logger } from '@infra/logger'
import { OUTBOX_LOGS } from '@common/messages/constants/logs/outbox'
import { ANALYTICS_LOGS } from '@common/messages/constants/analytics/analytics'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { WORKER_CONSTANTS } from '@common/messages/constants/workers/workers'
import type { Job } from 'bullmq'
import type { IMaintenanceJobData } from '@infra/outbox/interfaces/maintenance-job-data.interface'

const ATTEMPTS = 3

function makeDeps() {
  return {
    maintenance: {
      sweepExpiredEvents: vi
        .fn()
        .mockResolvedValue({ acquired: true, completed: true, deleted: 0, batches: 1, continued: false }),
      purgeOldEvents: vi
        .fn()
        .mockResolvedValue({ acquired: true, completed: true, deleted: 0, batches: 0, continued: false }),
      purgeFailedEvents: vi
        .fn()
        .mockResolvedValue({ acquired: true, completed: true, deleted: 0, batches: 1, continued: false }),
    },
    analyticsRetention: {
      purgeExpiredData: vi.fn().mockResolvedValue(undefined),
    },
    loginData: {
      eraseOldLoginRecords: vi.fn().mockResolvedValue(undefined),
      clearExpiredResetLinks: vi.fn().mockResolvedValue(undefined),
    },
  }
}

function makeJob(
  name: string,
  attemptsMade = 0,
  attempts = ATTEMPTS,
  data: IMaintenanceJobData = { schedulerId: `maintenance:${name}` },
): Job<IMaintenanceJobData> {
  return {
    id: 'job-1',
    name,
    data,
    attemptsMade,
    opts: { attempts },
  } as unknown as Job<IMaintenanceJobData>
}

function lastAttempt(name: string): Job<IMaintenanceJobData> {
  return makeJob(name, ATTEMPTS - 1)
}

describe('createMaintenanceJobProcessor', () => {
  let deps: ReturnType<typeof makeDeps>
  let process: ReturnType<typeof createMaintenanceJobProcessor>

  beforeEach(() => {
    vi.clearAllMocks()
    deps = makeDeps()
    process = createMaintenanceJobProcessor(deps as unknown as MaintenanceDeps)
  })

  describe('apagar inscrições de marketing finalizadas', () => {
    it('runs with the daily retention purge, after it, and only there', async () => {
      const marketing = {
        sweep: vi.fn().mockResolvedValue(undefined),
        eraseFinished: vi.fn().mockResolvedValue(undefined),
      }
      const withMarketing = createMaintenanceJobProcessor({ ...deps, marketing } as unknown as MaintenanceDeps)

      await withMarketing(makeJob(QUEUE.JOBS.FIVE_MIN_SWEEP))
      expect(marketing.eraseFinished).not.toHaveBeenCalled()

      await withMarketing(makeJob(QUEUE.JOBS.RETENTION_PURGE))
      expect(marketing.eraseFinished).toHaveBeenCalledOnce()
      expect(deps.maintenance.purgeOldEvents.mock.invocationCallOrder[0]).toBeLessThan(
        marketing.eraseFinished.mock.invocationCallOrder[0],
      )
    })

    it('reports a failure under its own phase', async () => {
      const failure = new Error('db down')
      const marketing = { sweep: vi.fn(), eraseFinished: vi.fn().mockRejectedValue(failure) }
      const withMarketing = createMaintenanceJobProcessor({ ...deps, marketing } as unknown as MaintenanceDeps)

      await withMarketing(lastAttempt(QUEUE.JOBS.RETENTION_PURGE))

      expect(mockFailuresInc).toHaveBeenCalledExactlyOnceWith({
        phase: 'marketing_erase_finished',
        outcome: 'exhausted',
      })
      expect(logger.error).toHaveBeenCalledExactlyOnceWith(
        { error: failure },
        'Falha ao apagar inscrições de marketing finalizadas',
      )
    })
  })

  describe('dados de login', () => {
    it.each([
      ['eraseOldLoginRecords', 'login_records_purge', 'Falha ao apagar registros de login antigos'],
      ['clearExpiredResetLinks', 'reset_links_cleanup', 'Falha ao apagar links de redefinição de senha vencidos'],
    ] as const)(
      '%s runs once a day, and its failure is counted under its own phase',
      async (method, phase, message) => {
        const failure = new Error('db down')

        await process(makeJob(QUEUE.JOBS.RETENTION_PURGE))
        expect(deps.loginData[method]).toHaveBeenCalledOnce()

        deps.loginData[method].mockRejectedValue(failure)
        await process(lastAttempt(QUEUE.JOBS.RETENTION_PURGE))

        expect(mockFailuresInc).toHaveBeenCalledExactlyOnceWith({ phase, outcome: 'exhausted' })
        expect(logger.error).toHaveBeenCalledExactlyOnceWith({ error: failure }, message)
      },
    )
  })

  it('records when each phase actually completed, and does NOT stamp success on skipped lock or partial continuation', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-26T06:00:00Z') })
    deps.loginData.eraseOldLoginRecords.mockRejectedValue(new Error('db down'))
    deps.maintenance.purgeOldEvents.mockResolvedValueOnce({
      acquired: false,
      completed: false,
      deleted: 0,
      batches: 0,
      continued: false,
    })

    await process(lastAttempt(QUEUE.JOBS.RETENTION_PURGE))
    vi.useRealTimers()

    expect(mockLastSuccessSet.mock.calls).toEqual([[{ phase: 'reset_links_cleanup' }, 1_798_264_800]])
  })

  describe('varredura de 5 minutos (expiry + marketing, sem five_min_pending)', () => {
    it('runs expiry sweep followed by marketing recovery when wired', async () => {
      const marketing = { sweep: vi.fn().mockResolvedValue(undefined), eraseFinished: vi.fn() }
      const withMarketing = createMaintenanceJobProcessor({ ...deps, marketing } as unknown as MaintenanceDeps)

      await withMarketing(makeJob(QUEUE.JOBS.FIVE_MIN_SWEEP))

      expect(deps.maintenance.sweepExpiredEvents).toHaveBeenCalledOnce()
      expect(marketing.sweep).toHaveBeenCalledOnce()
      expect(deps.maintenance.sweepExpiredEvents.mock.invocationCallOrder[0]).toBeLessThan(
        marketing.sweep.mock.invocationCallOrder[0],
      )
      expect(mockRunsInc).toHaveBeenCalledWith({ phase: 'five_min_sweep' })
      expect(mockRunsInc).toHaveBeenCalledWith({ phase: 'marketing_recovery' })
    })

    it('still runs expiry sweep when marketing recovery fails', async () => {
      const marketing = { sweep: vi.fn().mockRejectedValue(new Error('db down')), eraseFinished: vi.fn() }
      const withMarketing = createMaintenanceJobProcessor({ ...deps, marketing } as unknown as MaintenanceDeps)

      await withMarketing(lastAttempt(QUEUE.JOBS.FIVE_MIN_SWEEP))

      expect(deps.maintenance.sweepExpiredEvents).toHaveBeenCalledOnce()
      expect(mockFailuresInc).toHaveBeenCalledExactlyOnceWith({ phase: 'marketing_recovery', outcome: 'exhausted' })
    })
  })

  describe('retenções diárias e continuações determinísticas', () => {
    it('06h UTC roda auditoria de retenção e limpeza de login/links', async () => {
      await process(makeJob(QUEUE.JOBS.RETENTION_PURGE))

      expect(deps.maintenance.purgeOldEvents).toHaveBeenCalledOnce()
      expect(deps.analyticsRetention.purgeExpiredData).not.toHaveBeenCalled()
      expect(mockRunsInc).toHaveBeenCalledWith({ phase: 'retention_purge' })
    })

    it('07h UTC purga apenas analytics', async () => {
      await process(makeJob(QUEUE.JOBS.ANALYTICS_RETENTION))
      expect(deps.analyticsRetention.purgeExpiredData).toHaveBeenCalledOnce()
    })

    it('08h UTC e continuações de falhas executam apenas purgeFailedEvents com cutoff/roundId preservados', async () => {
      const cutoffIso = '2026-12-23T08:00:00.000Z'
      await process(
        makeJob(QUEUE.JOBS.FAILED_JOBS_CONTINUATION, 0, ATTEMPTS, {
          cutoffIso,
          roundId: '20261230080000',
          sequence: 2,
        }),
      )

      expect(deps.maintenance.purgeFailedEvents).toHaveBeenCalledWith(undefined, {
        cutoff: new Date(cutoffIso),
        roundId: '20261230080000',
        sequence: 2,
      })
      expect(deps.maintenance.purgeOldEvents).not.toHaveBeenCalled()
    })

    it('na última tentativa, a falha de analytics captura sem contexto extra', async () => {
      const purgeError = new Error('falha na retenção de analytics')
      deps.analyticsRetention.purgeExpiredData.mockRejectedValue(purgeError)

      await expect(process(lastAttempt(QUEUE.JOBS.ANALYTICS_RETENTION))).resolves.toBeUndefined()

      expect(logger.error).toHaveBeenCalledWith({ error: purgeError }, ANALYTICS_LOGS.RETENTION_ERROR)
      expect(mockCaptureError).toHaveBeenCalledWith(purgeError)
      expect(mockCaptureError.mock.calls[0]).toHaveLength(1)
    })
  })

  describe('política de falha do BullMQ', () => {
    it('duas fases falhando numa tentativa retentável sobem como AggregateError', async () => {
      const err1 = new Error('falha 1')
      const err2 = new Error('falha 2')
      deps.maintenance.purgeOldEvents.mockRejectedValue(err1)
      deps.loginData.eraseOldLoginRecords.mockRejectedValue(err2)

      await expect(process(makeJob(QUEUE.JOBS.RETENTION_PURGE, 0))).rejects.toMatchObject({
        errors: [err1, err2],
      })
    })

    it('uma única falha sobe como ela mesma', async () => {
      const single = new Error('só uma falhou')
      deps.maintenance.sweepExpiredEvents.mockRejectedValue(single)

      await expect(process(makeJob(QUEUE.JOBS.FIVE_MIN_SWEEP, 0))).rejects.toBe(single)
    })

    it('job desconhecido loga warn e retorna sem lançar', async () => {
      await expect(process(makeJob('job-que-nao-existe'))).resolves.toBeUndefined()

      expect(logger.warn).toHaveBeenCalledWith(
        { jobName: 'job-que-nao-existe', jobId: 'job-1' },
        OUTBOX_LOGS.MAINTENANCE_JOB_UNKNOWN,
      )
    })
  })
})

describe('startMaintenanceWorker', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('instancia o Worker sem inicializar sucesso artificial no boot', () => {
    const deps = makeDeps()
    const worker = startMaintenanceWorker(deps as unknown as MaintenanceDeps)

    expect(mockAttachRedisLogger).toHaveBeenCalledWith(expect.anything(), 'MaintenanceWorker')
    expect(mockWorkerConstructor).toHaveBeenCalledWith(
      QUEUE.NAMES.MAINTENANCE,
      expect.any(Function),
      expect.objectContaining({
        connection: expect.anything(),
        concurrency: WORKER_CONSTANTS.MAINTENANCE.CONCURRENCY_LIMIT,
      }),
    )
    expect(mockLastSuccessSet).not.toHaveBeenCalled()
    expect(logger.info).toHaveBeenCalledWith(OUTBOX_LOGS.MAINTENANCE_WORKER_STARTED)
    expect(worker).toBeDefined()
  })
})
