import type { MailChannel } from '@infra/mail/interfaces/mail-sender.interface'

/** One e-mail to one recipient. A job never carries more: each outbox event is one e-mail. */
export interface IMailJobData {
  /** The recipient, or `STAFF_LIST` for the staff channel, whose addresses only the relay knows. */
  to: string
  channel: MailChannel
  replyTo?: string
  subject: string
  message: string
  html: string
  /** The person asked for this very e-mail (a password reset), so a past complaint does not stop it. */
  requestedByRecipient?: boolean
  context?: Record<string, unknown>
}
