import { Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import type { MailChannel } from '@infra/mail/interfaces/mail-sender.interface'

export interface MailChannelState {
  readonly channel: MailChannel
  readonly paused: boolean
  readonly pausedUntil: Date | null
  readonly pauseReason: string | null
  readonly consecutiveFailures: number
}

export interface IMailChannelControlRepository {
  getChannelState(channel: MailChannel, now?: Date): Promise<Result<MailChannelState, AppError>>
  pauseChannel(channel: MailChannel, pausedUntil: Date, reason: string): Promise<Result<void, AppError>>
  recordSuccess(channel: MailChannel): Promise<Result<void, AppError>>
}
