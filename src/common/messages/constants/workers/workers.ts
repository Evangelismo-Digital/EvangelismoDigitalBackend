export const WORKER_CONSTANTS = {
  MAIL: {
    CONCURRENCY_LIMIT: 5,
    LOCK_DURATION_MS: 60_000,
    STALLED_INTERVAL_MS: 30_000,
  },
  OUTBOX_DISPATCH: {
    CONCURRENCY_LIMIT: 5,
    LOCK_DURATION_MS: 30_000,
    STALLED_INTERVAL_MS: 30_000,
  },
  OUTBOX_RECOVERY: {
    CONCURRENCY_LIMIT: 1,
    GLOBAL_CONCURRENCY_LIMIT: 1,
    LOCK_DURATION_MS: 60_000,
    STALLED_INTERVAL_MS: 30_000,
  },
  MARKETING_SIGNUP: {
    LOCK_DURATION_MS: 30_000,
    STALLED_INTERVAL_MS: 30_000,
  },
  MAINTENANCE: {
    CONCURRENCY_LIMIT: 1,
  },
  QUEUE: {
    JOB_ATTEMPTS: 3,
    BACKOFF_TYPE: 'exponential' as const,
    BACKOFF_DELAY_MS: 10_000,
    BACKOFF_JITTER: 0.3,
  },
  IDEMPOTENCY_TTL: {
    /**
     * Longer than a send can take, shorter than the time BullMQ needs to notice a dead
     * worker (LOCK_DURATION_MS): the next worker must not find the mark of the dead one.
     */
    PROCESSING_SECONDS: 45,
    COMPLETED_SECONDS: 86_400,
    /** Longer than the 30 minutes Brevo remembers an idempotency key. */
    REFUSALS_SECONDS: 3_600,
  },
} as const
