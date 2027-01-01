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
const mockLogWorkerErrors = vi.fn()

vi.mock('@infra/redis/clients/clients', () => ({
  createWorkerConnection: vi.fn().mockReturnValue({}),
}))

vi.mock('@infra/redis/connections/redis-bullMQ-connection', () => ({
  attachRedisLogger: (...args: unknown[]) => mockAttachRedisLogger(...args),
}))

vi.mock('@infra/redis/connections/log-worker-errors', () => ({
  logWorkerErrors: (...args: unknown[]) => mockLogWorkerErrors(...args),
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
import { err, ok } from '@common/utils/result'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import type { Job } from 'bullmq'
import type { IMaintenanceJobData } from '@infra/outbox/interfaces/maintenance-job-data.interface'

const ATTEMPTS = 3

function makeDeps() {
  return {
    runs: { recordCompletion: vi.fn().mockResolvedValue(ok(undefined)), lastCompletions: vi.fn() },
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
      purgeExpiredData: vi.fn().mockResolvedValue({ completed: true }),
    },
    loginData: {
      eraseOldLoginRecords: vi.fn().mockResolvedValue({ completed: true }),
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

    expect(mockLastSuccessSet.mock.calls).toEqual([[{ phase: 'reset_links_cleanup' }, 1_798_264_800]])

    mockLastSuccessSet.mockClear()
    deps.maintenance.purgeFailedEvents.mockResolvedValueOnce({
      acquired: true,
      completed: false,
      deleted: 500,
      batches: 1,
      continued: true,
    })
    await process(makeJob(QUEUE.JOBS.FAILED_JOBS_CLEANUP))
    expect(mockLastSuccessSet).not.toHaveBeenCalled()

    deps.maintenance.purgeFailedEvents.mockResolvedValueOnce({
      acquired: true,
      completed: true,
      deleted: 10,
      batches: 1,
      continued: false,
    })
    await process(makeJob(QUEUE.JOBS.FAILED_JOBS_CLEANUP))
    expect(mockLastSuccessSet).toHaveBeenCalledExactlyOnceWith({ phase: 'failed_jobs_cleanup' }, 1_798_264_800)

    mockLastSuccessSet.mockClear()
    // Its time ran out, or another worker had the lock: not a success either.
    deps.analyticsRetention.purgeExpiredData.mockResolvedValueOnce({ completed: false })
    await process(makeJob(QUEUE.JOBS.ANALYTICS_RETENTION))
    expect(mockLastSuccessSet).not.toHaveBeenCalled()
    await process(makeJob(QUEUE.JOBS.ANALYTICS_RETENTION))
    expect(mockLastSuccessSet).toHaveBeenCalledExactlyOnceWith({ phase: 'analytics_retention' }, 1_798_264_800)
    // The same moment is kept in the database, for after a restart.
    expect(deps.runs.recordCompletion.mock.calls).toEqual([
      ['reset_links_cleanup', new Date('2026-12-26T06:00:00Z')],
      ['failed_jobs_cleanup', new Date('2026-12-26T06:00:00Z')],
      ['analytics_retention', new Date('2026-12-26T06:00:00Z')],
    ])

    vi.useRealTimers()
  })

  it('is still a success when only the date could not be stored', async () => {
    const failure = new DatabaseQueryError(new Error('db down'))
    deps.runs.recordCompletion.mockResolvedValue(err(failure))

    await process(makeJob(QUEUE.JOBS.ANALYTICS_RETENTION))

    expect(mockFailuresInc).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      { err: failure, phase: 'analytics_retention' },
      'Conclusão da limpeza não registrada no banco',
    )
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
      expect(logger.info).not.toHaveBeenCalled()
    })

    it('still runs expiry sweep when marketing recovery fails', async () => {
      const failure = new Error('db down')
      const marketing = { sweep: vi.fn().mockRejectedValue(failure), eraseFinished: vi.fn() }
      const withMarketing = createMaintenanceJobProcessor({ ...deps, marketing } as unknown as MaintenanceDeps)

      await withMarketing(lastAttempt(QUEUE.JOBS.FIVE_MIN_SWEEP))

      expect(deps.maintenance.sweepExpiredEvents).toHaveBeenCalledOnce()
      expect(mockFailuresInc).toHaveBeenCalledExactlyOnceWith({ phase: 'marketing_recovery', outcome: 'exhausted' })
      expect(logger.error).toHaveBeenCalledExactlyOnceWith(
        { error: failure },
        'Falha na recuperação de inscrições de marketing',
      )
      expect(mockCaptureError).toHaveBeenCalledExactlyOnceWith(failure, { phase: 'marketing_recovery' })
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

    it('continuação sem data (undefined) extrai opções indefinidas sem lançar', async () => {
      await process(makeJob(QUEUE.JOBS.FAILED_JOBS_CLEANUP, 0, ATTEMPTS, undefined as unknown as IMaintenanceJobData))

      expect(deps.maintenance.purgeFailedEvents).toHaveBeenCalledWith(undefined, {
        cutoff: undefined,
        roundId: undefined,
        sequence: undefined,
      })
    })

    it('EXPIRY_SWEEP_CONTINUATION executa sweepExpiredEvents com opções preservadas e reporta falha com phase five_min_sweep', async () => {
      const cutoffIso = '2026-12-30T12:00:00.000Z'
      await process(
        makeJob(QUEUE.JOBS.EXPIRY_SWEEP_CONTINUATION, 0, ATTEMPTS, {
          cutoffIso,
          roundId: '20261230120000',
          sequence: 3,
        }),
      )

      expect(deps.maintenance.sweepExpiredEvents).toHaveBeenCalledExactlyOnceWith({
        cutoff: new Date(cutoffIso),
        roundId: '20261230120000',
        sequence: 3,
      })
      expect(mockRunsInc).toHaveBeenCalledWith({ phase: 'five_min_sweep' })
      expect(mockLastSuccessSet).toHaveBeenCalledWith({ phase: 'five_min_sweep' }, expect.any(Number))

      const sweepErr = new Error('expiry continuation failed')
      deps.maintenance.sweepExpiredEvents.mockRejectedValueOnce(sweepErr)
      await process(lastAttempt(QUEUE.JOBS.EXPIRY_SWEEP_CONTINUATION))

      expect(mockFailuresInc).toHaveBeenCalledWith({ phase: 'five_min_sweep', outcome: 'exhausted' })
      expect(logger.error).toHaveBeenCalledWith({ error: sweepErr }, OUTBOX_LOGS.FIVE_MIN_SWEEP_EXPIRY_ERROR)
      expect(mockCaptureError).toHaveBeenCalledWith(sweepErr)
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
    it('duas fases falhando numa tentativa retentável sobem como AggregateError e logam retrying com attempt correto', async () => {
      const err1 = new Error('falha 1')
      const err2 = new Error('falha 2')
      deps.maintenance.purgeOldEvents.mockRejectedValue(err1)
      deps.loginData.eraseOldLoginRecords.mockRejectedValue(err2)

      await expect(process(makeJob(QUEUE.JOBS.RETENTION_PURGE, 1, ATTEMPTS))).rejects.toMatchObject({
        errors: [err1, err2],
      })

      expect(mockFailuresInc).toHaveBeenCalledWith({ phase: 'retention_purge', outcome: 'retrying' })
      expect(mockFailuresInc).toHaveBeenCalledWith({ phase: 'login_records_purge', outcome: 'retrying' })
      expect(logger.warn).toHaveBeenCalledWith(
        { error: err1, phase: 'retention_purge', attempt: 2 },
        OUTBOX_LOGS.MAINTENANCE_PHASE_RETRYING,
      )
      expect(logger.warn).toHaveBeenCalledWith(
        { error: err2, phase: 'login_records_purge', attempt: 2 },
        OUTBOX_LOGS.MAINTENANCE_PHASE_RETRYING,
      )
      expect(logger.error).not.toHaveBeenCalled()
      expect(mockCaptureError).not.toHaveBeenCalled()
    })

    it('uma única falha sobe como ela mesma e registra métrica e warn de retrying', async () => {
      const single = new Error('só uma falhou')
      deps.maintenance.sweepExpiredEvents.mockRejectedValue(single)

      await expect(process(makeJob(QUEUE.JOBS.FIVE_MIN_SWEEP, 0, ATTEMPTS))).rejects.toBe(single)

      expect(mockFailuresInc).toHaveBeenCalledExactlyOnceWith({ phase: 'five_min_sweep', outcome: 'retrying' })
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        { error: single, phase: 'five_min_sweep', attempt: 1 },
        OUTBOX_LOGS.MAINTENANCE_PHASE_RETRYING,
      )
      expect(logger.error).not.toHaveBeenCalled()
      expect(mockCaptureError).not.toHaveBeenCalled()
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

  it('publishes every phase at 0 when it starts, so an alert sees the first failure', () => {
    startMaintenanceWorker(makeDeps() as unknown as MaintenanceDeps)

    expect(mockRunsInc).toHaveBeenCalledWith({ phase: 'five_min_sweep' }, 0)
    expect(mockRunsInc).toHaveBeenCalledWith({ phase: 'failed_jobs_cleanup' }, 0)
    expect(mockFailuresInc).toHaveBeenCalledWith({ phase: 'analytics_retention', outcome: 'retrying' }, 0)
    expect(mockFailuresInc).toHaveBeenCalledWith({ phase: 'analytics_retention', outcome: 'exhausted' }, 0)
  })

  it('instancia o Worker sem inicializar sucesso artificial no boot', () => {
    const deps = makeDeps()
    const worker = startMaintenanceWorker(deps as unknown as MaintenanceDeps)

    expect(mockAttachRedisLogger).toHaveBeenCalledWith(expect.anything(), 'MaintenanceWorker')
    expect(mockLogWorkerErrors).toHaveBeenCalledWith(worker, 'MaintenanceWorker')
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
