export const QUEUE = {
  NAMES: {
    MAIL: 'mail-queue',
    MAINTENANCE: 'maintenance-queue',
    OUTBOX_DISPATCH: 'outbox-dispatch-queue',
    OUTBOX_RECOVERY: 'outbox-recovery-queue',
    MARKETING_SIGNUP: 'marketing-signup-queue',
  },
  JOBS: {
    OUTBOX_DISPATCH: 'outbox-dispatch',
    OUTBOX_RECOVERY: 'recover-outbox-events',
    FIVE_MIN_SWEEP: 'five-min-sweep',
    MIDNIGHT_SCAN: 'midnight-scan',
    RETENTION_PURGE: 'retention-purge',
    ANALYTICS_RETENTION: 'analytics-retention',
    FAILED_JOBS_CLEANUP: 'failed-jobs-cleanup',
    FAILED_JOBS_CONTINUATION: 'failed-jobs-cleanup-continuation',
    EXPIRY_SWEEP_CONTINUATION: 'expiry-sweep-continuation',
    MARKETING_SIGNUP: 'marketing-signup',
  },
  SCHEDULER_IDS: {
    OUTBOX_RECOVERY: 'outbox-recovery',
    FIVE_MIN_SWEEP: 'maintenance:five-min-sweep',
    MIDNIGHT_SCAN: 'maintenance:midnight-scan',
    RETENTION_PURGE: 'maintenance:retention-purge',
    ANALYTICS_RETENTION: 'maintenance:analytics-retention',
    FAILED_JOBS_CLEANUP: 'maintenance:failed-jobs-cleanup',
  },
} as const
