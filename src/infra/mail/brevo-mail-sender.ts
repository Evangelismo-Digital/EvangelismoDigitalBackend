import { circuitBreaker, handleWhen, SamplingBreaker, CircuitBreakerPolicy, CircuitState } from 'cockatiel'
import type { SentMessageInfo } from '@infra/mail/interfaces/mail-sender.interface'
import { MailSender, SendMailRequest } from '@infra/mail/interfaces/mail-sender.interface'
import { logger } from '@infra/logger'
import { EMAIL_LOGS } from '@common/messages/constants/email/email'
import { MailProviderError } from '@infra/mail/errors/mail-provider-error'
import { buildHttpSentMessageInfo, buildMailProviderError, sanitizeMailSubject } from './http-mail-helpers'

const BREVO_SEND_PATH = '/v3/smtp/email'

export interface BrevoCircuitBreakerConfig {
  enabled: boolean
  failureThreshold: number
  samplingWindowMs: number
  minThroughput: number
  halfOpenAfterMs: number
}

export interface BrevoMailSenderConfig {
  apiKey: string
  senderEmail: string
  senderName: string
  replyToEmail?: string
  apiBaseUrl: string
  timeoutMs: number
  circuitBreaker: BrevoCircuitBreakerConfig
}

interface BrevoSendPayload {
  sender: { name: string; email: string }
  replyTo?: { email: string }
  to: Array<{ email: string }>
  subject: string
  htmlContent: string
  textContent: string
  headers?: { idempotencyKey: string }
}

/**
 * Transactional e-mail sender backed by Brevo's REST API (`POST /v3/smtp/email`).
 *
 * An error answer becomes a `MailProviderError` that says what it means (see
 * `buildMailProviderError`). Only "unavailable" and no answer at all count towards
 * opening the circuit: a refused e-mail says nothing about Brevo's health.
 */
export class BrevoMailSender implements MailSender {
  private readonly breaker: CircuitBreakerPolicy | null

  constructor(
    private readonly config: BrevoMailSenderConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.breaker = createBrevoBreaker(config.circuitBreaker)
    this.breaker?.onBreak(() => {
      logger.warn(EMAIL_LOGS.BREVO_CIRCUIT_OPENED)
    })
  }

  async send(request: SendMailRequest): Promise<SentMessageInfo> {
    if (!this.breaker) {
      return this.dispatch(request)
    }

    return this.breaker.execute(() => this.dispatch(request))
  }

  get circuitState(): CircuitState | null {
    return this.breaker?.state ?? null
  }

  private async dispatch(request: SendMailRequest): Promise<SentMessageInfo> {
    const endpoint = `${trimTrailingSlash(this.config.apiBaseUrl)}${BREVO_SEND_PATH}`
    const payload = buildBrevoPayload(this.config, request)

    const response = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'api-key': this.config.apiKey,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.config.timeoutMs),
    })

    if (!response.ok) {
      throw await buildMailProviderError('Brevo API', response)
    }

    return buildHttpSentMessageInfo('Brevo', response, this.config.senderEmail, request.to)
  }
}

function buildBrevoPayload(config: BrevoMailSenderConfig, request: SendMailRequest): BrevoSendPayload {
  const replyToEmail = request.replyTo ?? config.replyToEmail
  return {
    sender: { name: config.senderName, email: config.senderEmail },
    ...(replyToEmail ? { replyTo: { email: replyToEmail } } : {}),
    to: [{ email: request.to }],
    subject: sanitizeMailSubject(request.subject),
    htmlContent: request.html,
    textContent: request.message,
    // In the body, not an HTTP header: that is where Brevo reads it (remembered for 30 minutes).
    ...(request.idempotencyKey ? { headers: { idempotencyKey: request.idempotencyKey } } : {}),
  }
}

function trimTrailingSlash(url: string): string {
  let end = url.length
  while (end > 0 && url.codePointAt(end - 1) === 47) {
    end -= 1
  }
  return url.slice(0, end)
}

function createBrevoBreaker(cfg: BrevoCircuitBreakerConfig): CircuitBreakerPolicy | null {
  if (!cfg.enabled) {
    return null
  }

  return circuitBreaker(
    handleWhen((err) => !(err instanceof MailProviderError) || err.kind === 'unavailable'),
    {
      halfOpenAfter: cfg.halfOpenAfterMs,
      breaker: new SamplingBreaker({
        threshold: cfg.failureThreshold,
        duration: cfg.samplingWindowMs,
        minimumRps: cfg.minThroughput,
      }),
    },
  )
}
