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
  /**
   * Inscrição no Constant Contact. A concorrência é da FILA (env
   * MARKETING_SIGNUP_GLOBAL_CONCURRENCY), não de cada worker. O lock é renovado
   * enquanto o worker vive; curto, para que a vaga de um worker morto seja
   * liberada em até ~1 min.
   */
  MARKETING_SIGNUP: {
    LOCK_DURATION_MS: 30_000,
    STALLED_INTERVAL_MS: 30_000,
  },
  /**
   * Concorrência 1: as varreduras de manutenção são pesadas no banco e já se
   * excluem via DistributedLock. Deixar duas rodarem juntas só trocaria o lock
   * por espera, sem ganho — e a fila nunca tem mais que quatro jobs por hora.
   */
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
    PROCESSING_SECONDS: 300,
    COMPLETED_SECONDS: 86_400,
  },
} as const
