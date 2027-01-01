import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'

/** Why an event is waiting or failed: `last_error_code` in the database, and what an operator reads. */
export const OUTBOX_ERROR_CODES = {
  /** The provider will never accept this e-mail. */
  PROVIDER_PERMANENT: 'PROVIDER_PERMANENT',
  /** Every cycle failed. */
  TRANSIENT_EXHAUSTED: 'TRANSIENT_EXHAUSTED',
  TRANSIENT_RETRY: 'TRANSIENT_RETRY',
  /** The worker died, twice, in the middle of this e-mail. */
  WORKER_LOST: 'WORKER_LOST',
  ENQUEUE_FAILED: 'ENQUEUE_FAILED',
  /** This version does not know the event type (a newer API may have saved it). */
  UNKNOWN_EVENT_TYPE: 'UNKNOWN_EVENT_TYPE',
  PAYLOAD_INVALID: 'PAYLOAD_INVALID',
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED',
  CREDENTIALS_REFUSED: 'CREDENTIALS_REFUSED',
} as const

export type OutboxErrorCode = (typeof OUTBOX_ERROR_CODES)[keyof typeof OUTBOX_ERROR_CODES]

/** The codes an event can be FAILED with. */
export const TERMINAL_ERROR_CODES = [
  OUTBOX_ERROR_CODES.PROVIDER_PERMANENT,
  OUTBOX_ERROR_CODES.PAYLOAD_INVALID,
  OUTBOX_ERROR_CODES.TRANSIENT_EXHAUSTED,
] as const

export type TerminalErrorCode = (typeof TERMINAL_ERROR_CODES)[number]

/**
 * Durable outbox retry schedule indexed by completed dispatch attempt count:
 * - After 1st fail -> 1 min (42-60s)
 * - After 2nd fail -> 5 min (3m30s-5m)
 * - After 3rd fail -> 15 min (10m30s-15m)
 * - After 4th fail -> 1 h (42-60m)
 * - After 5th fail -> null (terminal FAILED)
 */
const JITTER_FACTOR = 0.3
const MIN_QUOTA_PAUSE_MS = 15 * 60_000
const NEXT_DAY_BUFFER_MS = 5 * 60_000

export function computeOutboxNextAttemptAt(
  completedAttempts: number,
  now: Date = new Date(),
  randomFn: () => number = Math.random,
): Date | null {
  const delays = OUTBOX_CONSTANTS.RECOVERY.RETRY_BASE_DELAYS_MS
  if (completedAttempts < 1) return now
  if (completedAttempts > delays.length) return null
  const baseMs = delays[completedAttempts - 1]

  const u = Math.min(1, Math.max(0, randomFn()))
  const jitteredMs = Math.round(baseMs * (1 - JITTER_FACTOR * u))
  return new Date(now.getTime() + jitteredMs)
}

export function computeQuotaResumeAt(now: Date = new Date(), retryAfterMs?: number): Date {
  if (retryAfterMs !== undefined && retryAfterMs > 0) {
    return new Date(now.getTime() + retryAfterMs)
  }

  const nextUtcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0)
  const target = nextUtcMidnight + NEXT_DAY_BUFFER_MS
  return new Date(Math.max(target, now.getTime() + MIN_QUOTA_PAUSE_MS))
}
