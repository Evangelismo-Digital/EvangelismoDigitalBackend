import { Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import type { MailChannel } from '@infra/mail/interfaces/mail-sender.interface'

/**
 *  - `QUOTA_EXCEEDED` ends by itself when its time is over;
 *  - `CREDENTIALS_REFUSED` ends only when one e-mail, tried every `PROBE_INTERVAL_MS`, is accepted.
 */
export type MailPauseReason = 'QUOTA_EXCEEDED' | 'CREDENTIALS_REFUSED'

export const PROBE_INTERVAL_MS = 15 * 60_000

export type MailChannelState =
  | { readonly status: 'open' }
  /** `probeDue`: the wait is over, and the next e-mail admitted is the one that finds out. */
  | {
      readonly status: 'paused'
      readonly reason: MailPauseReason
      readonly until: Date
      readonly probeDue: boolean
    }

export type MailChannelAdmission =
  | { readonly kind: 'open' }
  /** This e-mail alone may go: its result decides whether the channel reopens. */
  | { readonly kind: 'probe' }
  | { readonly kind: 'closed'; readonly until: Date; readonly reason: MailPauseReason }

export interface IMailChannelControlRepository {
  getChannelState(channel: MailChannel, now?: Date): Promise<Result<MailChannelState, AppError>>
  /** Asked right before each send. At most one caller per interval gets `probe`. */
  admit(channel: MailChannel, now?: Date): Promise<Result<MailChannelAdmission, AppError>>
  /** Never shortens a pause already in place. */
  pauseChannel(channel: MailChannel, until: Date, reason: MailPauseReason): Promise<Result<void, AppError>>
  /** After an accepted probe. A quota pause that started meanwhile stays. */
  reopenAfterProbe(channel: MailChannel): Promise<Result<void, AppError>>
}

export interface StoredChannelPause {
  readonly pausedUntil: Date | null
  readonly pauseReason: string | null
}

export function toChannelState(stored: StoredChannelPause | null | undefined, now: Date): MailChannelState {
  if (!stored?.pausedUntil) return { status: 'open' }

  const isOver = stored.pausedUntil.getTime() <= now.getTime()
  const reason = stored.pauseReason as MailPauseReason
  if (isOver && reason !== 'CREDENTIALS_REFUSED') return { status: 'open' }
  return { status: 'paused', reason, until: stored.pausedUntil, probeDue: isOver }
}
