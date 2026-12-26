import { emailSchema } from '@common/utils/email'

/**
 * Who may be signed up to the marketing list, decided on the server.
 *
 * Consent is the exact JSON boolean `true` and nothing else: a string such as
 * `"true"`, a `1` or an array never opts anyone in, because a form field that is
 * merely truthy is not an explicit choice. Every other failure here is a
 * marketing-only skip — the form itself was already accepted by its own schema
 * and its outcome never depends on this function.
 *
 * The same function runs again in the worker before each write, so a rule
 * tightened here also applies to events queued before the change.
 */

/** Constant Contact rejects longer addresses on this endpoint; never truncate. */
export const MARKETING_EMAIL_MAX = 50
/** Constant Contact's limit for `first_name` / `last_name`. */
export const MARKETING_NAME_MAX = 50

export interface MarketingSignupCandidate {
  email: string
  firstName?: string
  lastName?: string
}

export type MarketingSkipReason = 'no_opt_in' | 'invalid_email' | 'email_too_long'

export type MarketingSignupDecision =
  { eligible: true; candidate: MarketingSignupCandidate } | { eligible: false; reason: MarketingSkipReason }

export interface MarketingSignupInput {
  marketingOptIn: unknown
  email: unknown
  name: unknown
  lastName: unknown
}

export function evaluateMarketingSignup(input: MarketingSignupInput): MarketingSignupDecision {
  if (input.marketingOptIn !== true) {
    return { eligible: false, reason: 'no_opt_in' }
  }

  const email = normalizeEmail(input.email)
  if (typeof email !== 'string') {
    return { eligible: false, reason: email.reason }
  }

  const firstName = optionalName(input.name)
  const lastName = optionalName(input.lastName)

  return {
    eligible: true,
    candidate: { email, ...(firstName && { firstName }), ...(lastName && { lastName }) },
  }
}

function normalizeEmail(value: unknown): string | { reason: MarketingSkipReason } {
  if (typeof value !== 'string') {
    return { reason: 'invalid_email' }
  }

  const trimmed = value.trim().toLowerCase()
  const parsed = emailSchema.safeParse(trimmed)
  if (!parsed.success) {
    return { reason: 'invalid_email' }
  }

  return parsed.data.length > MARKETING_EMAIL_MAX ? { reason: 'email_too_long' } : parsed.data
}

/** A name worth sending, or `undefined` so the provider keeps whatever it already has. */
function optionalName(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }

  const trimmed = value.trim()
  return trimmed.length > 0 && trimmed.length <= MARKETING_NAME_MAX ? trimmed : undefined
}
