import { Job, Worker } from 'bullmq'
import { OutboxProcessor } from './outbox-processor'
import { CleanupRunResult, OutboxMaintenance } from './outbox-maintenance'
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

export interface MaintenanceDeps {
  processor?: OutboxProcessor
  maintenance: OutboxMaintenance
  analyticsRetention: AnalyticsRetention
  loginData: { eraseOldLoginRecords(): Promise<void>; clearExpiredResetLinks(): Promise<void> }
  marketing?: { sweep(): Promise<void>; eraseFinished(): Promise<void> }
}

interface Phase {
  name: string
  run: (job: MaintenanceJob) => Promise<unknown>
  errorMessage: string
  onSuccess?: string
  sentryContext?: Record<string, unknown>
}

type MaintenanceJob = Job<IMaintenanceJobData>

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
      run: () => marketing.sweep(),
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
      run: () => loginData.clearExpiredResetLinks(),
      errorMessage: 'Falha ao apagar links de redefinição de senha vencidos',
    },
  ]

  if (marketing) {
    phases.push({
      name: 'marketing_erase_finished',
      run: () => marketing.eraseFinished(),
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

function markFinished({ name }: Phase): void {
  collectMetricsMaintenanceLastSuccess?.set({ phase: name }, Date.now() / 1000)
}

function phasesFor(jobName: string, deps: MaintenanceDeps): Phase[] {
  return PHASE_BUILDERS.get(jobName)?.(deps) ?? []
}

function isFinalAttempt(job: MaintenanceJob): boolean {
  return job.attemptsMade + 1 >= (job.opts.attempts ?? 1)
}

function isCleanupRunResult(value: unknown): value is CleanupRunResult {
  return typeof value === 'object' && value !== null && 'acquired' in value && 'completed' in value
}

function shouldMarkComplete(result: unknown): boolean {
  if (!isCleanupRunResult(result)) return true
  return result.acquired && result.completed
}

async function runPhase(phase: Phase, job: MaintenanceJob): Promise<{ error: unknown } | null> {
  collectMetricsOutboxCronRuns?.inc({ phase: phase.name })

  try {
    const result = await phase.run(job)
    if (shouldMarkComplete(result)) {
      markFinished(phase)
    }

    if (phase.onSuccess) {
      logger.info(phase.onSuccess)
    }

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

async function runAllPhases(phases: Phase[], job: MaintenanceJob): Promise<unknown[]> {
  const failures: unknown[] = []
  for (const phase of phases) {
    const outcome = await runPhase(phase, job)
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

    const failures = await runAllPhases(phases, job)

    if (failures.length > 0 && !isFinalAttempt(job)) {
      throw asThrowable(failures)
    }
  }
}

export function startMaintenanceWorker(deps: MaintenanceDeps): Worker<IMaintenanceJobData> {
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
