import { Queue } from 'bullmq'
import { CRON_SCHEDULES } from '@common/messages/constants/cron/cron'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { OUTBOX_LOGS } from '@common/messages/constants/logs/outbox'
import { logger } from '@infra/logger'
import { getMaintenanceQueue } from '@infra/outbox/queue/maintenance-queue'
import { IMaintenanceJobData } from '@infra/outbox/interfaces/maintenance-job-data.interface'

interface MaintenanceSchedule {
  schedulerId: string
  jobName: string
  pattern: string
}

const MAINTENANCE_SCHEDULES: readonly MaintenanceSchedule[] = [
  {
    schedulerId: QUEUE.SCHEDULER_IDS.FIVE_MIN_SWEEP,
    jobName: QUEUE.JOBS.FIVE_MIN_SWEEP,
    pattern: CRON_SCHEDULES.EVERY_FIVE_MINUTES,
  },
  {
    schedulerId: QUEUE.SCHEDULER_IDS.RETENTION_PURGE,
    jobName: QUEUE.JOBS.RETENTION_PURGE,
    pattern: CRON_SCHEDULES.RETENTION_PURGE_UTC,
  },
  {
    schedulerId: QUEUE.SCHEDULER_IDS.ANALYTICS_RETENTION,
    jobName: QUEUE.JOBS.ANALYTICS_RETENTION,
    pattern: CRON_SCHEDULES.ANALYTICS_RETENTION_UTC,
  },
  {
    schedulerId: QUEUE.SCHEDULER_IDS.FAILED_JOBS_CLEANUP,
    jobName: QUEUE.JOBS.FAILED_JOBS_CLEANUP,
    pattern: CRON_SCHEDULES.FAILED_JOBS_CLEANUP_UTC,
  },
]

export async function startMaintenanceScheduler(
  queue: Queue<IMaintenanceJobData> = getMaintenanceQueue(),
): Promise<void> {
  if (typeof queue.removeJobScheduler === 'function') {
    await queue.removeJobScheduler(QUEUE.SCHEDULER_IDS.MIDNIGHT_SCAN).catch(() => undefined)
  }

  for (const schedule of MAINTENANCE_SCHEDULES) {
    await queue.upsertJobScheduler(
      schedule.schedulerId,
      { pattern: schedule.pattern, tz: 'UTC' },
      { name: schedule.jobName, data: { schedulerId: schedule.schedulerId } },
    )
  }

  logger.info(OUTBOX_LOGS.SCHEDULER_CONFIGURED)
}
