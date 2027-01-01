/** The hour, in UTC, each daily cleanup starts (03:00, 04:00 and 05:00 in Brasília). */
export const DAILY_CLEANUP_HOURS_UTC = {
  /** Login records, reset links, finished signups, and the audit of old waiting events. */
  RETENTION_PURGE: 6,
  ANALYTICS_RETENTION: 7,
  /** Outbox events that failed at least 7 days ago. */
  FAILED_JOBS_CLEANUP: 8,
} as const

export const CRON_SCHEDULES = {
  /** Every 5 minutes (expiry sweep + marketing recovery) */
  EVERY_FIVE_MINUTES: '0 */5 * * * *',
  RETENTION_PURGE_UTC: `0 0 ${DAILY_CLEANUP_HOURS_UTC.RETENTION_PURGE} * * *`,
  ANALYTICS_RETENTION_UTC: `0 0 ${DAILY_CLEANUP_HOURS_UTC.ANALYTICS_RETENTION} * * *`,
  FAILED_JOBS_CLEANUP_UTC: `0 0 ${DAILY_CLEANUP_HOURS_UTC.FAILED_JOBS_CLEANUP} * * *`,
} as const
