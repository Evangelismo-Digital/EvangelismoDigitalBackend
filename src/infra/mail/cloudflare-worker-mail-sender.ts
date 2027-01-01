import type { MailSender, SendMailRequest, SentMessageInfo } from '@infra/mail/interfaces/mail-sender.interface'
import { MailProviderError } from '@infra/mail/errors/mail-provider-error'
import { buildHttpSentMessageInfo, buildMailProviderError, sanitizeMailSubject } from './http-mail-helpers'

const NOTIFY_SECRET_HEADER = 'X-Notify-Secret'

export interface CloudflareWorkerMailSenderConfig {
  endpointUrl: string
  secret?: string
  senderEmail: string
  timeoutMs: number
}

/**
 * Staff notification sender backed by the private Cloudflare Email Worker relay
 * (`POST /send` authenticated via `X-Notify-Secret`). Uses Cloudflare Email Sending
 * to verified staff addresses at zero Brevo quota cost. The addresses live only in a
 * secret of the relay, so none is sent to it.
 */
export class CloudflareWorkerMailSender implements MailSender {
  constructor(
    private readonly config: CloudflareWorkerMailSenderConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(request: SendMailRequest): Promise<SentMessageInfo> {
    const secret = this.config.secret?.trim() ?? ''
    if (!secret) {
      throw new MailProviderError('CLOUDFLARE_EMAIL_NOTIFY_SECRET is not configured', 'refused')
    }

    const response = await this.fetchImpl(this.config.endpointUrl, {
      method: 'POST',
      headers: {
        [NOTIFY_SECRET_HEADER]: secret,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        ...(request.replyTo ? { replyTo: request.replyTo } : {}),
        subject: sanitizeMailSubject(request.subject),
        html: request.html,
        text: request.message,
      }),
      signal: AbortSignal.timeout(this.config.timeoutMs),
    })

    if (!response.ok) {
      throw await buildMailProviderError('Cloudflare Email Worker', response)
    }

    return buildHttpSentMessageInfo('CloudflareWorker', response, this.config.senderEmail, request.to)
  }
}
