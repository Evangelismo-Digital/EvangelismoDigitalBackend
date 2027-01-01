import { MailProviderError } from '@infra/mail/errors/mail-provider-error'
import {
  type MailPauseReason,
  PROBE_INTERVAL_MS,
} from '@infra/mail/repositories/mail-channel-control-repository.interface'
import { computeQuotaResumeAt } from '@infra/outbox/policies/outbox-retry-policy'

/** What to do with an e-mail after trying to send it, or after deciding not to. */
export type SendOutcome =
  | { readonly kind: 'sent' }
  | { readonly kind: 'suppressed' }
  /** The e-mail was not to blame: it waits for the channel, and the cycle does not count. */
  | { readonly kind: 'paused'; readonly until: Date; readonly reason: MailPauseReason }
  | { readonly kind: 'rejected'; readonly error: unknown }
  | { readonly kind: 'retry'; readonly error: unknown }

/** The provider's own answer, however deep it was wrapped; `null` when there was no answer. */
export function findProviderAnswer(error: unknown): MailProviderError | null {
  if (error instanceof MailProviderError) return error
  return error instanceof Error && error.cause ? findProviderAnswer(error.cause) : null
}

export function readSendFailure(error: unknown, now = new Date()): SendOutcome {
  const answer = findProviderAnswer(error)
  return answer ? readAnswer(answer, error, now) : { kind: 'retry', error }
}

function readAnswer(answer: MailProviderError, error: unknown, now: Date): SendOutcome {
  switch (answer.kind) {
    case 'duplicate':
      return { kind: 'sent' }
    case 'rejected':
      return { kind: 'rejected', error }
    case 'quota':
      return { kind: 'paused', reason: 'QUOTA_EXCEEDED', until: computeQuotaResumeAt(now, answer.retryAfterMs) }
    case 'refused':
      return {
        kind: 'paused',
        reason: 'CREDENTIALS_REFUSED',
        until: new Date(now.getTime() + PROBE_INTERVAL_MS),
      }
    case 'unavailable':
      return { kind: 'retry', error }
  }
}
