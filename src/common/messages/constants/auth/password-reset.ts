export const PASSWORD_RESET_CONSTANTS = {
  /** Janela fixa de validade do token (30 min desde a emissão, sem renovação no reenvio). */
  TOKEN_EXPIRES_IN_MINUTES: 30,
  /** Bytes de entropia do token (64 hex chars). */
  TOKEN_LENGTH_BYTES: 32,
  /**
   * Orçamento de retry do job de e-mail: 3 tentativas × backoff fixo de 30s
   * (~1 min no pior caso), sempre validando expiresAt antes de cada envio.
   */
  JOB_ATTEMPTS: 3,
  JOB_BACKOFF_DELAY_MS: 30_000,
} as const
