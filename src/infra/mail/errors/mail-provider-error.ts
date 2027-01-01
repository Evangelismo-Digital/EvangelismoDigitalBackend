/**
 * What an error ANSWERED by a provider means. No answer at all (network, timeout, open
 * circuit) is never one of these: nobody knows whether that e-mail went out.
 *
 *  - `rejected`: this e-mail will never be accepted;
 *  - `quota`: the account sent all it may for now;
 *  - `refused`: wrong credentials, address or account settings — no e-mail can go out;
 *  - `duplicate`: the provider already has this very e-mail;
 *  - `unavailable`: it may work in a moment.
 */
export type MailRefusalKind = 'rejected' | 'quota' | 'refused' | 'duplicate' | 'unavailable'

export class MailProviderError extends Error {
  constructor(
    message: string,
    readonly kind: MailRefusalKind,
    readonly retryAfterMs?: number,
  ) {
    super(message)
    this.name = 'MailProviderError'
  }
}
