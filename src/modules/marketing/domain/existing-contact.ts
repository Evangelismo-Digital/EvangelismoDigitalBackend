import type { ContactLookup } from '@infra/providers/constant-contact/constant-contact-api-client'

type Settled =
  { status: 'SUCCEEDED'; reason: 'already_on_list' } | { status: 'SUPERSEDED'; reason: 'unsubscribed_after_opt_in' }

const SECOND = 1_000

/**
 * The safety rule, applied before every signup call: a late try must never put
 * someone back who unsubscribed after opting in. `null` means "go ahead".
 *
 * Unsubscribing is checked before membership because an unsubscribed contact still
 * lists its memberships. When in doubt about the date, the unsubscribe wins.
 */
export function settleExistingContact(contact: ContactLookup, optedInAt: Date): Settled | null {
  if (!contact.found) return null

  if (contact.permission === 'unsubscribed') {
    return unsubscribedBefore(contact.optedOutAt, optedInAt)
      ? null
      : { status: 'SUPERSEDED', reason: 'unsubscribed_after_opt_in' }
  }

  return contact.onList ? { status: 'SUCCEEDED', reason: 'already_on_list' } : null
}

/** Compared in whole seconds, the precision Constant Contact reports. */
function unsubscribedBefore(optedOutAt: Date | null, optedInAt: Date): boolean {
  if (!optedOutAt) return false
  return Math.floor(optedOutAt.getTime() / SECOND) < Math.floor(optedInAt.getTime() / SECOND)
}
