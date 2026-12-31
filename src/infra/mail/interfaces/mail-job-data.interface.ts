import type { MailChannel } from '@infra/mail/interfaces/mail-sender.interface'

export interface IMailJobData {
  to: string
  /** Stable logical recipient key ('user' | 'staff') used for selective retry and idempotency. */
  recipientKey?: string
  replyTo?: string
  subject: string
  message: string
  html: string
  channel?: MailChannel
  context?: Record<string, unknown>
}
