import { ErrorType } from '@common/types/error-type/error-type'
import { FailureMode } from '@common/types/failure-mode/failure-mode.enum'
import { TelemetryReason } from '@common/types/telemetry/telemetry-reason.enum'
import { InfrastructureError } from '@common/errors/infrastructure-error'

/**
 * Every Constant Contact failure, as a closed-set reason code.
 *
 * The reason is the only thing that travels: no provider message, no axios
 * error (whose config carries the Authorization header and, on the token
 * endpoint, the refresh token), no URL (the reconciliation lookup puts the
 * address in a query string). Routing follows `failureMode`, like every other
 * provider here; `pausesIntegration` marks the credential/account problems that
 * stop ALL work until an operator acts, instead of failing one event at a time.
 */
export const RETRYABLE_REASONS = [
  'provider_unavailable',
  'timeout',
  'network_error',
  'throttled',
  'refresh_in_progress',
  'token_store_unavailable',
  /** Our own shared 4 requests/second is spent; nothing was sent. */
  'rate_limited_locally',
  /** Redis cannot count requests, so none is sent. */
  'gate_unavailable',
  /** This worker is stopping; another one, or its next run, takes over. */
  'shutting_down',
  'quota_exceeded',
] as const

export const PAUSING_REASONS = [
  'invalid_grant',
  'invalid_client',
  'missing_refresh_token',
  'token_request_rejected',
  'token_store_unreadable',
  'unauthorized',
] as const

export const EVENT_REASONS = [
  /** One 401 on a contact call: recoverable once through the token manager. */
  'access_token_rejected',
  'validation_rejected',
  'target_forbidden',
  'target_not_found',
  /** Read-only preflight: the configured list is not the active "ApologetIA" list. */
  'target_mismatch',
  'unexpected_response',
  'invalid_token_response',
] as const

export type ConstantContactReason =
  (typeof RETRYABLE_REASONS)[number] | (typeof PAUSING_REASONS)[number] | (typeof EVENT_REASONS)[number]

export interface ConstantContactErrorDetails {
  httpStatus?: number
  /** Provider `error_key`s only — machine codes, never free text. */
  errorKeys?: string[]
  /** From a valid Retry-After, when the provider sent one. */
  retryAfterMs?: number
}

const retryable = new Set<string>(RETRYABLE_REASONS)
const pausing = new Set<string>(PAUSING_REASONS)

export class ConstantContactError extends InfrastructureError {
  public readonly reason: ConstantContactReason
  public readonly httpStatus?: number
  public readonly errorKeys?: string[]
  public readonly retryAfterMs?: number
  public readonly pausesIntegration: boolean

  constructor(reason: ConstantContactReason, details: ConstantContactErrorDetails = {}) {
    super(
      { code: `CONSTANT_CONTACT_${reason.toUpperCase()}`, message: `Constant Contact: ${reason}` },
      undefined,
      ErrorType.SERVICE_UNAVAILABLE,
      retryable.has(reason) ? FailureMode.RETRYABLE : FailureMode.PERMANENT,
      TelemetryReason.PROVIDER_ERROR,
    )
    this.name = 'ConstantContactError'
    this.reason = reason
    this.httpStatus = details.httpStatus
    this.errorKeys = details.errorKeys
    this.retryAfterMs = details.retryAfterMs
    this.pausesIntegration = pausing.has(reason)
  }
}
