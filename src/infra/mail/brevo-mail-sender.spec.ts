import { describe, it, expect, vi, beforeEach } from 'vitest'
import { CircuitState } from 'cockatiel'
import { BrevoMailSender, BrevoMailSenderConfig } from './brevo-mail-sender'
import { isPermanentSmtpError } from './workers/mail-worker'
import { logger } from '@infra/logger'
import { EMAIL_LOGS } from '@common/messages/constants/email/email'

const BASE_CONFIG: BrevoMailSenderConfig = {
  apiKey: 'test-brevo-key',
  senderEmail: 'equipe@apologetia.com.br',
  senderName: 'ApologetIA',
  replyToEmail: 'equipe@apologetia.com.br',
  apiBaseUrl: 'https://api.brevo.com',
  timeoutMs: 5_000,
  circuitBreaker: {
    enabled: false,
    failureThreshold: 0.5,
    samplingWindowMs: 60_000,
    minThroughput: 2,
    halfOpenAfterMs: 30_000,
  },
}

const SAMPLE_REQUEST = {
  to: 'visitante@example.com',
  subject: 'Boas-vindas ao ApologetIA',
  message: 'Olá, Maria!',
  html: '<p>Olá, Maria!</p>',
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('BrevoMailSender', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('sends transactional email to Brevo v3 REST API with sender, replyTo, htmlContent, and textContent', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse(201, { messageId: '<brevo-123@smtp>' }))
    const sender = new BrevoMailSender(BASE_CONFIG, fetchMock)

    const info = await sender.send(SAMPLE_REQUEST)

    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.brevo.com/v3/smtp/email')
    expect(init?.method).toBe('POST')
    expect(init?.headers).toMatchObject({
      'api-key': 'test-brevo-key',
      'content-type': 'application/json',
      accept: 'application/json',
    })

    const payload = JSON.parse(String(init?.body)) as Record<string, unknown>
    expect(payload).toEqual({
      sender: { name: 'ApologetIA', email: 'equipe@apologetia.com.br' },
      replyTo: { email: 'equipe@apologetia.com.br' },
      to: [{ email: 'visitante@example.com' }],
      subject: 'Boas-vindas ao ApologetIA',
      htmlContent: '<p>Olá, Maria!</p>',
      textContent: 'Olá, Maria!',
    })
    expect(info.messageId).toBe('<brevo-123@smtp>')
    expect(info.accepted).toEqual(['visitante@example.com'])
    expect(info.rejected).toEqual([])
    expect(info.response).toBe('201 Brevo')
    expect(sender.circuitState).toBeNull()
  })

  it('trims one or more trailing slashes from apiBaseUrl before appending /v3/smtp/email', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(201, { messageId: '<slash-1>' }))
      .mockResolvedValueOnce(jsonResponse(201, { messageId: '<slash-2>' }))
      .mockResolvedValueOnce(jsonResponse(201, { messageId: '<slash-3>' }))

    const singleSlash = new BrevoMailSender({ ...BASE_CONFIG, apiBaseUrl: 'https://api.brevo.com/' }, fetchMock)
    await singleSlash.send(SAMPLE_REQUEST)
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.brevo.com/v3/smtp/email')

    const multiSlash = new BrevoMailSender({ ...BASE_CONFIG, apiBaseUrl: 'https://api.brevo.com///' }, fetchMock)
    await multiSlash.send(SAMPLE_REQUEST)
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.brevo.com/v3/smtp/email')

    const onlySlashes = new BrevoMailSender({ ...BASE_CONFIG, apiBaseUrl: '///' }, fetchMock)
    await onlySlashes.send(SAMPLE_REQUEST)
    expect(fetchMock.mock.calls[2][0]).toBe('/v3/smtp/email')
  })

  it('sanitizes multiline or padded subjects into a single trimmed line before sending to Brevo', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse(201, { messageId: '<brevo-789@smtp>' }))
    const sender = new BrevoMailSender(BASE_CONFIG, fetchMock)

    await sender.send({
      ...SAMPLE_REQUEST,
      subject: '\n      Nova decisão por Cristo registrada\r\n    ',
    })

    const payload = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as Record<string, unknown>
    expect(payload.subject).toBe('Nova decisão por Cristo registrada')
  })

  it('omits replyTo when replyToEmail is not configured', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse(201, { messageId: '<brevo-456@smtp>' }))
    const sender = new BrevoMailSender({ ...BASE_CONFIG, replyToEmail: undefined }, fetchMock)

    await sender.send(SAMPLE_REQUEST)

    const payload = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as Record<string, unknown>
    expect(payload.replyTo).toBeUndefined()
  })

  it.each([400, 401, 403, 404])('marks HTTP %i from Brevo as permanent so BullMQ stops retrying', async (status) => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(status, { code: 'invalid_parameter', message: 'Invalid email' }))
    const sender = new BrevoMailSender(BASE_CONFIG, fetchMock)

    const error = await sender.send(SAMPLE_REQUEST).catch((err: unknown) => err)

    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe(`Brevo API HTTP ${status}: Invalid email`)
    expect(isPermanentSmtpError(error)).toBe(true)
  })

  it.each([402, 408, 429, 500, 502, 503])(
    'treats HTTP %i from Brevo as transient so BullMQ does not drop valid mail',
    async (status) => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse(status, { message: 'Temporary or quota limit' }))
      const sender = new BrevoMailSender(BASE_CONFIG, fetchMock)

      const error = await sender.send(SAMPLE_REQUEST).catch((err: unknown) => err)

      expect(error).toBeInstanceOf(Error)
      expect(isPermanentSmtpError(error)).toBe(false)
    },
  )

  it('classifies HTTP 402 (credits exhausted) as a quota error with optional Retry-After hint', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'not_enough_credits', message: 'Daily limit reached' }), {
        status: 402,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '3600' },
      }),
    )
    const sender = new BrevoMailSender(BASE_CONFIG, fetchMock)

    const error = (await sender.send(SAMPLE_REQUEST).catch((err: unknown) => err)) as {
      isQuotaExceeded?: boolean
      retryAfterMs?: number
    }

    expect(error.isQuotaExceeded).toBe(true)
    expect(error.retryAfterMs).toBe(3_600_000)
    expect(isPermanentSmtpError(error)).toBe(false)
  })

  it('does NOT open the circuit breaker on permanent 4xx recipient errors', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(jsonResponse(400, { code: 'invalid_parameter', message: 'Bad email' })))
    const sender = new BrevoMailSender(
      {
        ...BASE_CONFIG,
        circuitBreaker: {
          enabled: true,
          failureThreshold: 0.5,
          samplingWindowMs: 1_000,
          minThroughput: 2,
          halfOpenAfterMs: 30_000,
        },
      },
      fetchMock,
    )

    await expect(sender.send(SAMPLE_REQUEST)).rejects.toThrow()
    await expect(sender.send(SAMPLE_REQUEST)).rejects.toThrow()
    await expect(sender.send(SAMPLE_REQUEST)).rejects.toThrow()

    expect(sender.circuitState).toBe(CircuitState.Closed)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('opens the circuit breaker after consecutive transient failures, logs warning, and fails fast while open', async () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(jsonResponse(503, { message: 'Down' })))
    const sender = new BrevoMailSender(
      {
        ...BASE_CONFIG,
        circuitBreaker: {
          enabled: true,
          failureThreshold: 0.5,
          samplingWindowMs: 1_000,
          minThroughput: 2,
          halfOpenAfterMs: 30_000,
        },
      },
      fetchMock,
    )

    await expect(sender.send(SAMPLE_REQUEST)).rejects.toThrow()
    await expect(sender.send(SAMPLE_REQUEST)).rejects.toThrow()

    expect(sender.circuitState).toBe(CircuitState.Open)
    expect(warnSpy).toHaveBeenCalledWith(EMAIL_LOGS.BREVO_CIRCUIT_OPENED)

    // Third call fails fast without hitting fetch
    await expect(sender.send(SAMPLE_REQUEST)).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
