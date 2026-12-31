import { ok, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import type { MailChannel } from '@infra/mail/interfaces/mail-sender.interface'
import type { IMailChannelControlRepository, MailChannelState } from './mail-channel-control-repository.interface'

interface StoredChannelRow {
  pausedUntil: Date | null
  pauseReason: string | null
  consecutiveFailures: number
}

function toMemoryChannelState(channel: MailChannel, row: StoredChannelRow | undefined, now: Date): MailChannelState {
  if (!row) {
    return { channel, paused: false, pausedUntil: null, pauseReason: null, consecutiveFailures: 0 }
  }
  const paused = row.pausedUntil !== null && row.pausedUntil.getTime() > now.getTime()
  return {
    channel,
    paused,
    pausedUntil: paused ? row.pausedUntil : null,
    pauseReason: paused ? row.pauseReason : null,
    consecutiveFailures: row.consecutiveFailures,
  }
}

export class InMemoryMailChannelControlRepository implements IMailChannelControlRepository {
  private readonly rows = new Map<MailChannel, StoredChannelRow>()

  getChannelState(channel: MailChannel, now = new Date()): Promise<Result<MailChannelState, AppError>> {
    return Promise.resolve(ok(toMemoryChannelState(channel, this.rows.get(channel), now)))
  }

  pauseChannel(channel: MailChannel, pausedUntil: Date, reason: string): Promise<Result<void, AppError>> {
    const existing = this.rows.get(channel)
    const effectiveUntil =
      existing?.pausedUntil && existing.pausedUntil.getTime() > pausedUntil.getTime()
        ? existing.pausedUntil
        : pausedUntil
    this.rows.set(channel, {
      pausedUntil: effectiveUntil,
      pauseReason: reason,
      consecutiveFailures: (existing?.consecutiveFailures ?? 0) + 1,
    })
    return Promise.resolve(ok(undefined))
  }

  recordSuccess(channel: MailChannel): Promise<Result<void, AppError>> {
    this.rows.set(channel, {
      pausedUntil: null,
      pauseReason: null,
      consecutiveFailures: 0,
    })
    return Promise.resolve(ok(undefined))
  }
}
