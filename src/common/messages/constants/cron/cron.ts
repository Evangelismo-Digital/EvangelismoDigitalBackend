export const CRON_SCHEDULES = {
  /** Every 5 minutes (expiry sweep + marketing recovery) */
  EVERY_FIVE_MINUTES: '0 */5 * * * *',
  /** 06:00 UTC (03:00 BRT) — general retention & audit of valid old outbox rows */
  RETENTION_PURGE_UTC: '0 0 6 * * *',
  /** 07:00 UTC (04:00 BRT) — analytics retention, 1h after general retention */
  ANALYTICS_RETENTION_UTC: '0 0 7 * * *',
  /** 08:00 UTC (05:00 BRT) — purge FAILED outbox events >= 7 days since failedAt */
  FAILED_JOBS_CLEANUP_UTC: '0 0 8 * * *',
} as const
