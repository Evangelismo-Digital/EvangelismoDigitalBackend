import { ConstantContactError } from '@infra/providers/constant-contact/errors/constant-contact-error'

/**
 * What to do after a failed try — pure, so each rule is a test.
 *
 * - Problems with THIS request (a refused address) end it: trying again cannot help.
 * - Problems that hit EVERYONE (credentials, wrong list, throttling, daily quota)
 *   pause the queue and spend nobody's try.
 * - Problems on our own side (another worker renewing the token, Redis down) just
 *   put the signup back.
 * - Everything else is retried, with growing waits, 18 times: about three days of
 *   real trying. Time spent paused or switched off does not count, because tries
 *   are counted, not days.
 */
export const MAX_TRIES = 18

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

const FIRST_WAIT_MS = 30 * SECOND
const WAIT_GROWTH = 4
const LONGEST_WAIT_MS = 6 * HOUR
const JITTER = 0.2

/** Credentials or list refused: long enough to matter, short enough to notice the fix. */
export const ACCOUNT_PAUSE_MS = HOUR
const DEFAULT_THROTTLE_PAUSE_MS = MINUTE

const FAILURES_BEFORE_PAUSE = 5
const LONGEST_OUTAGE_PAUSE_MS = 15 * MINUTE

export type FailureDecision =
  | { kind: 'retry'; reason: string; delayMs: number }
  | { kind: 'dead'; reason: string; outage: boolean }
  | { kind: 'pause'; reason: string; pauseMs: number }
  | { kind: 'put_back'; reason: string; delayMs: number }

/** Credentials and list problems: one person's signup is not at fault, and an operator must act. */
const ACCOUNT_REASONS = new Set(['target_forbidden', 'target_not_found', 'target_mismatch'])

const PUT_BACK_MS = new Map<string, number>([
  ['shutting_down', 0],
  ['refresh_in_progress', 5 * SECOND],
  ['rate_limited_locally', 5 * SECOND],
  ['gate_unavailable', 30 * SECOND],
  ['token_store_unavailable', 30 * SECOND],
])

/** 30 s, 2 min, 8 min, 32 min, ~2 h, then 6 h. */
function plainWaitMs(tries: number): number {
  return Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * WAIT_GROWTH ** (tries - 1))
}

/** The wait after the given number of tries, varied by ±20 % and never above 6 h. */
export function retryWaitMs(tries: number, random: () => number): number {
  const factor = 1 - JITTER + random() * 2 * JITTER
  return Math.min(LONGEST_WAIT_MS, Math.round(plainWaitMs(tries) * factor))
}

/**
 * Extra wait, on top of the lease, before anyone may take a signup whose worker
 * died on try n (index n - 1). The first crash costs nothing extra; a signup that
 * keeps crashing its worker backs off like any other failure.
 */
export function crashWaitsMs(): number[] {
  return Array.from({ length: MAX_TRIES }, (_, index) => (index === 0 ? 0 : plainWaitMs(index + 1)))
}

/** How long the whole queue rests after this many provider failures in a row, or `null` to carry on. */
export function outagePauseMs(consecutiveFailures: number): number | null {
  const beyond = consecutiveFailures - FAILURES_BEFORE_PAUSE
  return beyond < 0 ? null : Math.min(LONGEST_OUTAGE_PAUSE_MS, MINUTE * 2 ** beyond)
}

export function decideAfterFailure(
  error: ConstantContactError,
  context: { tries: number; random: () => number },
): FailureDecision {
  const pauseMs = pauseForEveryoneMs(error)
  if (pauseMs !== null) return { kind: 'pause', reason: error.reason, pauseMs }

  const putBackMs = PUT_BACK_MS.get(error.reason)
  if (putBackMs !== undefined) return { kind: 'put_back', reason: error.reason, delayMs: putBackMs }

  if (isInvalidRequest(error)) return { kind: 'dead', reason: error.reason, outage: false }

  return context.tries >= MAX_TRIES
    ? { kind: 'dead', reason: 'tries_exhausted', outage: true }
    : { kind: 'retry', reason: error.reason, delayMs: retryWaitMs(context.tries, context.random) }
}

function pauseForEveryoneMs(error: ConstantContactError): number | null {
  if (error.pausesIntegration || ACCOUNT_REASONS.has(error.reason)) return ACCOUNT_PAUSE_MS
  if (error.reason === 'throttled' || error.reason === 'quota_exceeded') {
    return error.retryAfterMs ?? DEFAULT_THROTTLE_PAUSE_MS
  }
  return null
}

function isInvalidRequest(error: ConstantContactError): boolean {
  if (error.reason === 'validation_rejected') return true
  const status = error.httpStatus ?? 0
  return error.reason === 'unexpected_response' && status >= 400 && status < 500
}
