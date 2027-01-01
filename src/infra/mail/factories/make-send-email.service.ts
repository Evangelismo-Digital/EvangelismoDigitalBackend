import { env } from '@config/env/index'
import { SendEmailUseCase } from '@infra/mail/services/send-email.service'
import { MailSender, SendMailRequest } from '@infra/mail/interfaces/mail-sender.interface'
import { BrevoMailSender } from '@infra/mail/brevo-mail-sender'
import { CloudflareWorkerMailSender } from '@infra/mail/cloudflare-worker-mail-sender'

function createMailSender(): MailSender {
  const brevoSender = new BrevoMailSender({
    apiKey: env.BREVO_API_KEY,
    senderEmail: env.BREVO_SENDER_EMAIL,
    senderName: env.BREVO_SENDER_NAME,
    replyToEmail: env.BREVO_REPLY_TO_EMAIL,
    apiBaseUrl: env.BREVO_API_BASE_URL,
    timeoutMs: env.BREVO_TIMEOUT_MS,
    circuitBreaker: {
      enabled: env.SMTP_CIRCUIT_BREAKER_ENABLED,
      failureThreshold: env.SMTP_CIRCUIT_BREAKER_FAILURE_THRESHOLD,
      samplingWindowMs: env.SMTP_CIRCUIT_BREAKER_SAMPLING_WINDOW_MS,
      minThroughput: env.SMTP_CIRCUIT_BREAKER_MIN_THROUGHPUT,
      halfOpenAfterMs: env.SMTP_CIRCUIT_BREAKER_HALF_OPEN_AFTER_MS,
    },
  })

  const cloudflareSender = new CloudflareWorkerMailSender({
    endpointUrl: env.CLOUDFLARE_EMAIL_NOTIFY_URL,
    secret: env.CLOUDFLARE_EMAIL_NOTIFY_SECRET,
    senderEmail: env.BREVO_SENDER_EMAIL,
    timeoutMs: env.CLOUDFLARE_EMAIL_NOTIFY_TIMEOUT_MS,
  })

  return {
    send(request: SendMailRequest) {
      return request.channel === 'cloudflare-worker' ? cloudflareSender.send(request) : brevoSender.send(request)
    },
  }
}

let mailSender: MailSender | null = null

/**
 * Instância única por processo: o cliente/breaker interno é reutilizado
 * entre jobs do mail-worker (que chama esta factory a cada job).
 */
export function makeSendEmailUseCase() {
  mailSender ??= createMailSender()
  return new SendEmailUseCase(mailSender)
}
