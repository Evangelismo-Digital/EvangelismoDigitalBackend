export const OUTBOX_CONSTANTS = {
  LOCK_KEYS: {
    OUTBOX_EXPIRY_SWEEP: 'lock:outbox-expiry-sweep',
    OUTBOX_RETENTION: 'lock:outbox-retention',
    OUTBOX_FAILED_PURGE: 'lock:outbox-failed-purge',
    OUTBOX_RECOVERY_ADMISSION: 'outbox:recovery:admission',
    OUTBOX_RECOVERY_CURSOR_PREFIX: 'outbox:recovery:cursor:',
  },
  LOCK_TTL_MS: {
    DEFAULT: 10_000,
    CLEANUP: 30_000,
  },
  THRESHOLDS: {
    /**
     * Limiar após o qual um SENDING sem resultado entra na investigação de abandono (5 min).
     * Como a recuperação sempre consulta o job vivo na Mail Queue antes de reivindicar,
     * 5 min evita falso positivo enquanto recupera tokens de 30 min com ~25 min úteis.
     */
    STUCK_SENDING_MS: 300_000,
    PENDING_MIN_AGE_MS: 60_000,
    MAX_DISPATCH_ATTEMPTS: 5,
  },
  RECOVERY: {
    EVERY_MS: 30_000,
    PENDING_LIMIT: 10,
    STUCK_LIMIT: 10,
    INSPECT_LIMIT_PER_CLASS: 50,
    ADMISSION_SPACING_MS: 1_500,
    PRESSURE_RECHECK_EVERY: 5,
    CYCLE_BUDGET_MS: 27_000,
    JITTER: 0.3,
    RETRY_BASE_DELAYS_MS: [60_000, 300_000, 900_000, 3_600_000] as number[],
  },
  RETENTION: {
    /** Prazo de auditoria de eventos válidos antigos (não deleta PENDING/SENDING por idade). */
    DAYS: 14,
    /** Eventos FAILED com pelo menos N dias completos desde failedAt podem ser expurgados. */
    FAILED_DAYS: 7,
    BATCH_SIZE: 500,
    PAUSE_MS: 250,
    PAUSE_JITTER: 0.3,
    BUDGET_MS: 60_000,
    CONTINUATION_DELAY_MS: 30_000,
  },
} as const
