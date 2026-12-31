import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'

export const OUTBOX_ERROR_CODES = {
  PROVIDER_PERMANENT: 'PROVIDER_PERMANENT',
  TRANSIENT_EXHAUSTED: 'TRANSIENT_EXHAUSTED',
  TRANSIENT_RETRY: 'TRANSIENT_RETRY',
  ENQUEUE_FAILED: 'ENQUEUE_FAILED',
  BREVO_QUOTA_EXCEEDED: 'BREVO_QUOTA_EXCEEDED',
  SUPPRESSED: 'SUPPRESSED',
  PAYLOAD_INVALID: 'PAYLOAD_INVALID',
} as const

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
