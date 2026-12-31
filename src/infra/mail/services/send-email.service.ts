import { Attachment } from 'nodemailer/lib/mailer'
import type { MailChannel, SentMessageInfo } from '@infra/mail/interfaces/mail-sender.interface'
import { Result, ok, err } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { SmtpDispatchError } from '@infra/mail/errors/smtp-dispatch-error'
import { MailSender } from '@infra/mail/interfaces/mail-sender.interface'

interface SendEmailUseCaseRequest {
  to: string
  replyTo?: string
  subject: string
  message: string
  html: string
  attachments?: Attachment[]
  channel?: MailChannel
}

export class SendEmailUseCase {
  constructor(private readonly mailSender: MailSender) {}

  async execute({
    to,
    replyTo,
    subject,
    message,
    html,
    attachments,
    channel,
  }: SendEmailUseCaseRequest): Promise<Result<SentMessageInfo, AppError>> {
    try {
      const info = await this.mailSender.send({ to, replyTo, subject, message, html, attachments, channel })
      return ok(info)
    } catch (error) {
      return err(new SmtpDispatchError(error))
    }
  }
}
