import { Job, Worker } from 'bullmq'
import type { IMaintenanceRunRepository } from '@infra/outbox/repositories/maintenance-run.repository'
import { isErr } from '@common/utils/result'
import { OutboxMaintenance } from './outbox-maintenance'
import { AnalyticsRetention } from './analytics-retention'
import { logger } from '@infra/logger'
import { captureError } from '@infra/sentry/capture'
import {
  collectMetricsMaintenanceLastSuccess,
  collectMetricsOutboxCronRuns,
  collectMetricsOutboxCronFailures,
} from '@infra/metrics/outbox-metrics'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { OUTBOX_LOGS } from '@common/messages/constants/logs/outbox'
import { ANALYTICS_LOGS } from '@common/messages/constants/analytics/analytics'
import { WORKER_CONSTANTS } from '@common/messages/constants/workers/workers'
import { createWorkerConnection } from '@infra/redis/clients/clients'
import { attachRedisLogger } from '@infra/redis/connections/redis-bullMQ-connection'
import { logWorkerErrors } from '@infra/redis/connections/log-worker-errors'
import { IMaintenanceJobData } from '@infra/outbox/interfaces/maintenance-job-data.interface'

/** `completed: false` = it stopped at its time limit, or another worker is on it. That is not a success. */
interface PhaseResult {
  readonly completed: boolean
}

export interface MaintenanceDeps {
  runs: IMaintenanceRunRepository
  maintenance: OutboxMaintenance
  analyticsRetention: AnalyticsRetention
  loginData: { eraseOldLoginRecords(): Promise<PhaseResult>; clearExpiredResetLinks(): Promise<void> }
  marketing?: { sweep(): Promise<void>; eraseFinished(): Promise<void> }
}

interface Phase {
  name: string
  run: (job: MaintenanceJob) => Promise<PhaseResult>
  errorMessage: string
  sentryContext?: Record<string, unknown>
}

type MaintenanceJob = Job<IMaintenanceJobData>

/** For the phases that either finish or throw. */
async function finishing(work: Promise<void>): Promise<PhaseResult> {
  await work
  return { completed: true }
}

function parseIsoDate(iso: string | undefined): Date | undefined {
  if (!iso) return undefined
  const parsed = new Date(iso)
  return Number.isNaN(parsed.getTime()) ? undefined : parsed
}

function continuationOptsFromJob(job: MaintenanceJob) {
  const data = job.data as Partial<IMaintenanceJobData> | undefined
  return {
    cutoff: parseIsoDate(data?.cutoffIso),
    roundId: data?.roundId,
    sequence: data?.sequence,
  }
}

function fiveMinSweepPhases({ maintenance, marketing }: MaintenanceDeps): Phase[] {
  const phases: Phase[] = [
    {
      name: 'five_min_sweep',
      run: () => maintenance.sweepExpiredEvents(),
      errorMessage: OUTBOX_LOGS.FIVE_MIN_SWEEP_EXPIRY_ERROR,
    },
  ]

  if (marketing) {
    phases.push({
      name: 'marketing_recovery',
      run: () => finishing(marketing.sweep()),
      errorMessage: 'Falha na recuperação de inscrições de marketing',
      sentryContext: { phase: 'marketing_recovery' },
    })
  }

  return phases
}

function retentionPurgePhases({ maintenance, loginData, marketing }: MaintenanceDeps): Phase[] {
  const phases: Phase[] = [
    {
      name: 'retention_purge',
      run: () => maintenance.purgeOldEvents(),
      errorMessage: OUTBOX_LOGS.RETENTION_CRON_ERROR,
    },
    {
      name: 'login_records_purge',
      run: () => loginData.eraseOldLoginRecords(),
      errorMessage: 'Falha ao apagar registros de login antigos',
    },
    {
      name: 'reset_links_cleanup',
      run: () => finishing(loginData.clearExpiredResetLinks()),
      errorMessage: 'Falha ao apagar links de redefinição de senha vencidos',
    },
  ]

  if (marketing) {
    phases.push({
      name: 'marketing_erase_finished',
      run: () => finishing(marketing.eraseFinished()),
      errorMessage: 'Falha ao apagar inscrições de marketing finalizadas',
    })
  }

  return phases
}

function analyticsRetentionPhases({ analyticsRetention }: MaintenanceDeps): Phase[] {
  return [
    {
      name: 'analytics_retention',
      run: () => analyticsRetention.purgeExpiredData(),
      errorMessage: ANALYTICS_LOGS.RETENTION_ERROR,
    },
  ]
}

function failedJobsCleanupPhases({ maintenance }: MaintenanceDeps): Phase[] {
  return [
    {
      name: 'failed_jobs_cleanup',
      run: (job) => maintenance.purgeFailedEvents(undefined, continuationOptsFromJob(job)),
      errorMessage: OUTBOX_LOGS.FAILED_PURGE_ERROR,
    },
  ]
}

function expiryContinuationPhases({ maintenance }: MaintenanceDeps): Phase[] {
  return [
    {
      name: 'five_min_sweep',
      run: (job) => maintenance.sweepExpiredEvents(continuationOptsFromJob(job)),
      errorMessage: OUTBOX_LOGS.FIVE_MIN_SWEEP_EXPIRY_ERROR,
    },
  ]
}

const PHASE_BUILDERS = new Map<string, (deps: MaintenanceDeps) => Phase[]>([
  [QUEUE.JOBS.FIVE_MIN_SWEEP, fiveMinSweepPhases],
  [QUEUE.JOBS.RETENTION_PURGE, retentionPurgePhases],
  [QUEUE.JOBS.ANALYTICS_RETENTION, analyticsRetentionPhases],
  [QUEUE.JOBS.FAILED_JOBS_CLEANUP, failedJobsCleanupPhases],
  [QUEUE.JOBS.FAILED_JOBS_CONTINUATION, failedJobsCleanupPhases],
  [QUEUE.JOBS.EXPIRY_SWEEP_CONTINUATION, expiryContinuationPhases],
])

async function markFinished({ name }: Phase, runs: IMaintenanceRunRepository): Promise<void> {
  const now = new Date()
  collectMetricsMaintenanceLastSuccess?.set({ phase: name }, now.getTime() / 1000)

  const recorded = await runs.recordCompletion(name, now)
  // The work is done: at worst a restart runs this cleanup once more.
  if (isErr(recorded)) logger.warn({ err: recorded.error, phase: name }, 'Conclusão da limpeza não registrada no banco')
}

function phasesFor(jobName: string, deps: MaintenanceDeps): Phase[] {
  return PHASE_BUILDERS.get(jobName)?.(deps) ?? []
}

export function phaseNamesOf(jobName: string, deps: MaintenanceDeps): string[] {
  return phasesFor(jobName, deps).map(({ name }) => name)
}

function isFinalAttempt(job: MaintenanceJob): boolean {
  return job.attemptsMade + 1 >= (job.opts.attempts ?? 1)
}

async function runPhase(
  phase: Phase,
  job: MaintenanceJob,
  runs: IMaintenanceRunRepository,
): Promise<{ error: unknown } | null> {
  collectMetricsOutboxCronRuns?.inc({ phase: phase.name })

  try {
    const { completed } = await phase.run(job)
    if (completed) await markFinished(phase, runs)
    return null
  } catch (error) {
    reportPhaseFailure(phase, job, error)
    return { error }
  }
}

function reportPhaseFailure(phase: Phase, job: MaintenanceJob, error: unknown): void {
  if (!isFinalAttempt(job)) {
    collectMetricsOutboxCronFailures?.inc({ phase: phase.name, outcome: 'retrying' })
    logger.warn({ error, phase: phase.name, attempt: job.attemptsMade + 1 }, OUTBOX_LOGS.MAINTENANCE_PHASE_RETRYING)
    return
  }

  collectMetricsOutboxCronFailures?.inc({ phase: phase.name, outcome: 'exhausted' })
  logger.error({ error }, phase.errorMessage)

  if (phase.sentryContext) {
    captureError(error, phase.sentryContext)
  } else {
    captureError(error)
  }
}

async function runAllPhases(phases: Phase[], job: MaintenanceJob, runs: IMaintenanceRunRepository): Promise<unknown[]> {
  const failures: unknown[] = []
  for (const phase of phases) {
    const outcome = await runPhase(phase, job, runs)
    if (outcome) failures.push(outcome.error)
  }
  return failures
}

function asThrowable(failures: unknown[]): Error {
  if (failures.length === 1 && failures[0] instanceof Error) {
    return failures[0]
  }
  return new AggregateError(failures, OUTBOX_LOGS.MAINTENANCE_PHASE_RETRYING)
}

export function createMaintenanceJobProcessor(deps: MaintenanceDeps) {
  return async (job: MaintenanceJob): Promise<void> => {
    const phases = phasesFor(job.name, deps)

    if (phases.length === 0) {
      logger.warn({ jobName: job.name, jobId: job.id }, OUTBOX_LOGS.MAINTENANCE_JOB_UNKNOWN)
      return
    }

    const failures = await runAllPhases(phases, job, deps.runs)

    if (failures.length > 0 && !isFinalAttempt(job)) {
      throw asThrowable(failures)
    }
  }
}

/** Born at 0: `increase()` cannot see the first failure of a series whose first value is 1. */
function publishZeroes(deps: MaintenanceDeps): void {
  for (const jobName of PHASE_BUILDERS.keys()) {
    for (const phase of phaseNamesOf(jobName, deps)) {
      collectMetricsOutboxCronRuns?.inc({ phase }, 0)
      collectMetricsOutboxCronFailures?.inc({ phase, outcome: 'retrying' }, 0)
      collectMetricsOutboxCronFailures?.inc({ phase, outcome: 'exhausted' }, 0)
    }
  }
}

export function startMaintenanceWorker(deps: MaintenanceDeps): Worker<IMaintenanceJobData> {
  publishZeroes(deps)
  const workerConnection = createWorkerConnection()
  attachRedisLogger(workerConnection, 'MaintenanceWorker')

  const worker = new Worker<IMaintenanceJobData>(QUEUE.NAMES.MAINTENANCE, createMaintenanceJobProcessor(deps), {
    connection: workerConnection,
    concurrency: WORKER_CONSTANTS.MAINTENANCE.CONCURRENCY_LIMIT,
  })

  logWorkerErrors(worker, 'MaintenanceWorker')
  logger.info(OUTBOX_LOGS.MAINTENANCE_WORKER_STARTED)

  return worker
}
