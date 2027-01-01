import { Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'

export type SuppressionReason = 'HARD_BOUNCE' | 'SPAM' | 'BLOCKED' | 'INVALID_EMAIL'

export interface EmailSuppressionEntry {
  readonly email: string
  readonly reason: SuppressionReason
  readonly createdAt: Date
}

/** The person complained, but the address works: an e-mail they ask for themselves still goes. */
const COMPLAINTS: ReadonlySet<SuppressionReason> = new Set(['SPAM', 'BLOCKED'])

export const isComplaint = (reason: SuppressionReason) => COMPLAINTS.has(reason)

/** Addresses compare without case or surrounding spaces. */
export const normalizeEmail = (email: string) => email.trim().toLowerCase()

export interface IEmailSuppressionRepository {
  /** `null` = nothing against this address. */
  findReason(email: string): Promise<Result<SuppressionReason | null, AppError>>
  /** A complaint never replaces the record that the address itself does not work. */
  upsertSuppression(email: string, reason: SuppressionReason, sourceEventId?: string): Promise<Result<void, AppError>>
  list(limit: number): Promise<Result<EmailSuppressionEntry[], AppError>>
  /** `false` = the address was not there. */
  remove(email: string): Promise<Result<boolean, AppError>>
}
