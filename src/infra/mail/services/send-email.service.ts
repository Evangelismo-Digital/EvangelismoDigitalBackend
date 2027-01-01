import type { MailSender, SendMailRequest, SentMessageInfo } from '@infra/mail/interfaces/mail-sender.interface'
import { Result, ok, err } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { SmtpDispatchError } from '@infra/mail/errors/smtp-dispatch-error'

export class SendEmailUseCase {
  constructor(private readonly mailSender: MailSender) {}

  async execute(request: SendMailRequest): Promise<Result<SentMessageInfo, AppError>> {
    try {
      return ok(await this.mailSender.send(request))
    } catch (error) {
      return err(new SmtpDispatchError(error))
    }
  }
}
