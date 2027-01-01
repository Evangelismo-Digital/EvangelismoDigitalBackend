import type SMTPPool from 'nodemailer/lib/smtp-pool'

/**
 * The result of a send, typed concretely.
 *
 * `nodemailer`'s top-level `SentMessageInfo` export is `export type
 * SentMessageInfo = any`, so using it turned every caller's `info` into `any`
 * and disabled type checking from here outwards. The transport this
 * application creates declares a real interface with `messageId`, `accepted`,
 * `rejected` and `response`, which is what the mail worker reads.
 *
 * Pooled variant since the sender enabled `pool: true`: the two differ only in
 * the smtp-transport-only `pending` field, which nothing here reads, and naming
 * the transport actually in use keeps the type honest rather than structurally
 * close enough.
 */
export type SentMessageInfo = SMTPPool.SentMessageInfo
import type { Attachment } from 'nodemailer/lib/mailer'

export const MAIL_CHANNELS = ['brevo', 'cloudflare-worker'] as const
export type MailChannel = (typeof MAIL_CHANNELS)[number]

/** Stands for the staff addresses, which live only in a secret of the Cloudflare relay. */
export const STAFF_LIST = 'staff-list'

export interface SendMailRequest {
  to: string
  replyTo?: string
  subject: string
  message: string
  html: string
  attachments?: Attachment[]
  channel?: MailChannel
  /** A UUID. The provider delivers two requests with the same key only once. */
  idempotencyKey?: string
}

export interface MailSender {
  send(request: SendMailRequest): Promise<SentMessageInfo>
}
