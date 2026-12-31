import { describe, it, expect, vi, beforeEach } from 'vitest'
import { CloudflareWorkerMailSender, type CloudflareWorkerMailSenderConfig } from './cloudflare-worker-mail-sender'
import { isPermanentSmtpError } from './workers/mail-worker'

const BASE_CONFIG: CloudflareWorkerMailSenderConfig = {
  endpointUrl: 'https://notify.apologetia.com.br/send',
  secret: 'test-notify-secret-32-chars-minimum',
  senderEmail: 'equipe@apologetia.com.br',
  timeoutMs: 5_000,
}

const SAMPLE_REQUEST = {
  to: 'equipe@apologetia.com.br',
  replyTo: 'maria@email.com',
  subject: 'Busca de igreja - CEP 24020-085',
  message: 'Nova busca de igreja - CEP 24020-085',
  html: '<p>Nova busca de igreja</p>',
  channel: 'cloudflare-worker' as const,
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('CloudflareWorkerMailSender', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('posts pre-rendered email with X-Notify-Secret header and visitor replyTo to the Worker relay', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(200, { success: true, messageId: '<cf-123@apologetia.com.br>' }))
    const sender = new CloudflareWorkerMailSender(BASE_CONFIG, fetchMock)

    const info = await sender.send(SAMPLE_REQUEST)

    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://notify.apologetia.com.br/send')
    expect(init?.method).toBe('POST')
    expect(init?.headers).toEqual({
      'X-Notify-Secret': 'test-notify-secret-32-chars-minimum',
      'content-type': 'application/json',
      accept: 'application/json',
    })
    expect(JSON.parse(String(init?.body))).toEqual({
      replyTo: 'maria@email.com',
      subject: 'Busca de igreja - CEP 24020-085',
      html: '<p>Nova busca de igreja</p>',
      text: 'Nova busca de igreja - CEP 24020-085',
    })
    expect(info.messageId).toBe('<cf-123@apologetia.com.br>')
    expect(info.accepted).toEqual(['equipe@apologetia.com.br'])
    expect(info.response).toBe('200 CloudflareWorker')
    expect(info.envelope).toEqual({
      from: 'equipe@apologetia.com.br',
      to: ['equipe@apologetia.com.br'],
    })
  })

  it('trims surrounding whitespace from secret and omits replyTo when not provided', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(200, { success: true, messageId: '<cf-trim@apologetia.com.br>' }))
    const sender = new CloudflareWorkerMailSender({ ...BASE_CONFIG, secret: '  trimmed-secret  ' }, fetchMock)

    await sender.send({ ...SAMPLE_REQUEST, replyTo: undefined })

    const [, init] = fetchMock.mock.calls[0]
    expect(init?.headers).toEqual({
      'X-Notify-Secret': 'trimmed-secret',
      'content-type': 'application/json',
      accept: 'application/json',
    })
    expect(JSON.parse(String(init?.body))).toEqual({
      subject: 'Busca de igreja - CEP 24020-085',
      html: '<p>Nova busca de igreja</p>',
      text: 'Nova busca de igreja - CEP 24020-085',
    })
  })

  it.each([undefined, '', '   '])(
    'fails permanently when secret is %j so BullMQ does not burn retries on misconfiguration',
    async (secret) => {
      const fetchMock = vi.fn<typeof fetch>()
      const sender = new CloudflareWorkerMailSender({ ...BASE_CONFIG, secret }, fetchMock)

      const error = await sender.send(SAMPLE_REQUEST).catch((err: unknown) => err)

      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe('CLOUDFLARE_EMAIL_NOTIFY_SECRET is not configured')
      expect(isPermanentSmtpError(error)).toBe(true)
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it.each([400, 401, 403, 404])('marks HTTP %i from Worker relay as permanent', async (status) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse(status, { message: 'Unauthorized' }))
    const sender = new CloudflareWorkerMailSender(BASE_CONFIG, fetchMock)

    const error = await sender.send(SAMPLE_REQUEST).catch((err: unknown) => err)

    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe(`Cloudflare Email Worker HTTP ${status}: Unauthorized`)
    expect(isPermanentSmtpError(error)).toBe(true)
  })

  it.each([429, 500, 502, 503])('treats HTTP %i from Worker relay as transient so BullMQ retries', async (status) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse(status, { message: 'Worker busy' }))
    const sender = new CloudflareWorkerMailSender(BASE_CONFIG, fetchMock)

    const error = await sender.send(SAMPLE_REQUEST).catch((err: unknown) => err)

    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe(`Cloudflare Email Worker HTTP ${status}: Worker busy`)
    expect(isPermanentSmtpError(error)).toBe(false)
  })
})
