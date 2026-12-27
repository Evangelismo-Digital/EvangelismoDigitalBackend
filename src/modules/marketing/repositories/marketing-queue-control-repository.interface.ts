import { Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'

export type QueueGate =
  | { open: true }
  /** `remainingMs: null` = paused by hand, until someone resumes it. */
  | { open: false; reason: string; remainingMs: number | null }

/**
 * One switch for the whole queue, read by every worker before it borrows a signup.
 * It lives in the database because Redis here keeps nothing on disk. A pause by
 * hand and an automatic one are independent: neither ends the other.
 */
export interface MarketingQueueControlRepository {
  gate(): Promise<Result<QueueGate, AppError>>
  /** Pauses for at least this long; a longer pause already running is kept. */
  pauseFor(ms: number, reason: string): Promise<Result<void, AppError>>
  /** Ends the automatic pause and forgets past failures; a pause by hand stays. */
  liftAutomaticPause(): Promise<Result<void, AppError>>
  pauseByHand(): Promise<Result<void, AppError>>
  /** Ends every pause. */
  resume(): Promise<Result<void, AppError>>
  /** One more provider failure in a row, counting every worker. Returns the new count. */
  recordFailure(): Promise<Result<number, AppError>>
  recordSuccess(): Promise<Result<void, AppError>>
  /** How long the queue has been paused by hand, in ms; 0 when it is not. */
  pausedByHandForMs(): Promise<Result<number, AppError>>
}
