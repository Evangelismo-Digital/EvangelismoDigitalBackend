import { ok, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import type { MailChannel } from '@infra/mail/interfaces/mail-sender.interface'
import {
  type IMailChannelControlRepository,
  type MailChannelAdmission,
  type MailChannelState,
  type MailPauseReason,
  PROBE_INTERVAL_MS,
  type StoredChannelPause,
  toChannelState,
} from './mail-channel-control-repository.interface'

export class InMemoryMailChannelControlRepository implements IMailChannelControlRepository {
  private readonly rows = new Map<MailChannel, StoredChannelPause>()

  getChannelState(channel: MailChannel, now = new Date()): Promise<Result<MailChannelState, AppError>> {
    return Promise.resolve(ok(toChannelState(this.rows.get(channel), now)))
  }

  admit(channel: MailChannel, now = new Date()): Promise<Result<MailChannelAdmission, AppError>> {
    const state = toChannelState(this.rows.get(channel), now)
    if (state.status === 'open') return Promise.resolve(ok({ kind: 'open' }))
    if (!state.probeDue) return Promise.resolve(ok({ kind: 'closed', until: state.until, reason: state.reason }))

    this.rows.set(channel, {
      pausedUntil: new Date(now.getTime() + PROBE_INTERVAL_MS),
      pauseReason: 'CREDENTIALS_REFUSED',
    })
    return Promise.resolve(ok({ kind: 'probe' }))
  }

  pauseChannel(channel: MailChannel, until: Date, reason: MailPauseReason): Promise<Result<void, AppError>> {
    const current = this.rows.get(channel)?.pausedUntil
    if (!current || current < until) this.rows.set(channel, { pausedUntil: until, pauseReason: reason })
    return Promise.resolve(ok(undefined))
  }

  reopenAfterProbe(channel: MailChannel): Promise<Result<void, AppError>> {
    if (this.rows.get(channel)?.pauseReason === 'CREDENTIALS_REFUSED') this.rows.delete(channel)
    return Promise.resolve(ok(undefined))
  }
}
