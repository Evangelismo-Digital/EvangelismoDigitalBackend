import { Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'

export type MarketingConsentStatus = 'PENDING' | 'PROCESSING' | 'SUCCEEDED' | 'DEAD' | 'SUPERSEDED'
export type FinalStatus = Exclude<MarketingConsentStatus, 'PENDING' | 'PROCESSING'>

/** How long a worker may hold a signup before anyone else may take it. */
export const LEASE_MS = 2 * 60 * 1000

export interface CreateMarketingConsentInput {
  formSubmissionId: number
  email: string
  firstName?: string
  lastName?: string
  listId: string
  source: string
  consentTextVersion: string
}

/** Enough to ring the worker: which signup, and from when it may be tried. */
export interface DueSignup {
  publicId: string
  nextAttemptAt: Date
}

/** A signup on loan to this worker. `lease` proves it: only the current holder can record a result. */
export interface LeasedSignup {
  publicId: string
  lease: Date
  /** Tries so far, this one included. */
  tries: number
  email: string
  firstName: string | null
  lastName: string | null
  listId: string
  consentedAt: Date
}

export type ClaimResult =
  | { claimed: true; signup: LeasedSignup }
  /** Finished, erased, or already superseded: nothing left to do. */
  | { claimed: false; reason: 'nothing_to_do' }
  /** Waiting for its time, or on loan to another worker: try again at `nextAttemptAt`. */
  | { claimed: false; reason: 'not_due'; nextAttemptAt: Date }

export interface SignupSummary {
  publicId: string
  status: MarketingConsentStatus
  tries: number
  consentedAt: Date
  nextAttemptAt: Date
  lastReason: string | null
  lastHttpStatus: number | null
}

/**
 * The tray of signups to deliver. Every time comparison uses the store's own
 * clock (Postgres's in production), so workers on machines whose clocks differ
 * still agree on what is due and whose loan has ended.
 */
export interface MarketingConsentRepository {
  /** Saves a signup due now. An older one still waiting for the same person and list gives way to it. */
  create(input: CreateMarketingConsentInput): Promise<Result<DueSignup, AppError>>

  /**
   * Borrows a due signup and counts the try, in one step: of two workers, one gets
   * it. A signup whose worker died is due again once its loan ends, plus
   * `crashWaitsMs[tries - 1]` more.
   */
  claim(publicId: string, crashWaitsMs: number[]): Promise<Result<ClaimResult, AppError>>

  /** Ends the loan with a final result. `false` when another worker holds the signup now. */
  finish(
    signup: Pick<LeasedSignup, 'publicId' | 'lease'>,
    outcome: { status: FinalStatus; reason: string; httpStatus: number | null },
  ): Promise<Result<boolean, AppError>>

  /** Ends the loan and waits. `countsAsTry: false` gives the try back. `null` when another worker holds it now. */
  release(
    signup: Pick<LeasedSignup, 'publicId' | 'lease'>,
    wait: { delayMs: number; reason: string; httpStatus: number | null; countsAsTry: boolean },
  ): Promise<Result<DueSignup | null, AppError>>

  /** Signups anyone may take now, longest-waiting first. */
  findDue(limit: number): Promise<Result<DueSignup[], AppError>>

  /** How long the longest-waiting due signup has been due, in ms; 0 when none is. */
  oldestDueMs(): Promise<Result<number, AppError>>

  list(filter: { status?: MarketingConsentStatus; limit: number }): Promise<Result<SignupSummary[], AppError>>

  /** Dead signups back to waiting, with every try available again. Returns the ones revived. */
  revive(target: { publicId: string } | 'all_dead', limit: number): Promise<Result<DueSignup[], AppError>>

  /** Erases signups that finished longer ago than their status is kept. Never touches waiting ones. */
  eraseFinished(keepMs: Record<FinalStatus, number>, limit: number): Promise<Result<number, AppError>>
}
