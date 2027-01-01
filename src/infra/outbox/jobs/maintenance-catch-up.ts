import type { Queue } from 'bullmq'
import { DAILY_CLEANUP_HOURS_UTC } from '@common/messages/constants/cron/cron'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { isErr } from '@common/utils/result'
import { logger } from '@infra/logger'
import { collectMetricsMaintenanceLastSuccess } from '@infra/metrics/outbox-metrics'
import type { IMaintenanceJobData } from '@infra/outbox/interfaces/maintenance-job-data.interface'
import { getMaintenanceQueue } from '@infra/outbox/queue/maintenance-queue'
import { type MaintenanceDeps, phaseNamesOf } from './maintenance-worker'

const DAILY_JOBS = [
  { jobName: QUEUE.JOBS.RETENTION_PURGE, hourUtc: DAILY_CLEANUP_HOURS_UTC.RETENTION_PURGE },
  { jobName: QUEUE.JOBS.ANALYTICS_RETENTION, hourUtc: DAILY_CLEANUP_HOURS_UTC.ANALYTICS_RETENTION },
  { jobName: QUEUE.JOBS.FAILED_JOBS_CLEANUP, hourUtc: DAILY_CLEANUP_HOURS_UTC.FAILED_JOBS_CLEANUP },
]

const DAY_MS = 24 * 60 * 60 * 1_000

function lastTickOf(hourUtc: number, now: Date): Date {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hourUtc)
  return new Date(today <= now.getTime() ? today : today - DAY_MS)
}

/**
 * Runs, when a worker starts, the daily cleanups that did not finish at their last hour —
 * the worker was down, or Redis lost the schedule — instead of leaving old personal data
 * for one more day. Also puts the date of each last success back in the metrics, which
 * start empty: a cleanup that never finished shows 0, so its alert fires.
 *
 * Never throws: a worker that cannot read this still has to send e-mails.
 */
export async function catchUpMissedCleanups(
  deps: MaintenanceDeps,
  queue: Queue<IMaintenanceJobData> = getMaintenanceQueue(),
  now = new Date(),
): Promise<void> {
  const completions = await deps.runs.lastCompletions()
  if (isErr(completions)) {
    logger.error({ err: completions.error }, 'Não foi possível verificar as limpezas perdidas')
    return
  }

  for (const { jobName, hourUtc } of DAILY_JOBS) {
    const lastTick = lastTickOf(hourUtc, now)
    const finishedAt = phaseNamesOf(jobName, deps).map((phase) => {
      const at = completions.value.get(phase)?.getTime() ?? 0
      collectMetricsMaintenanceLastSuccess?.set({ phase }, at / 1_000)
      return at
    })
    if (finishedAt.every((at) => at >= lastTick.getTime())) continue

    // The same id in every worker that starts now, so it runs once.
    await queue.add(jobName, {}, { jobId: `catch-up-${jobName}-${lastTick.getTime()}` })
    logger.warn({ jobName, lastTick }, 'Limpeza diária perdida: executando agora')
  }
}
