import { describe, it, expect, vi, beforeEach } from 'vitest'
import { CloudflareWorkerMailSender, type CloudflareWorkerMailSenderConfig } from './cloudflare-worker-mail-sender'
import { MailProviderError } from '@infra/mail/errors/mail-provider-error'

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
    'says the settings are wrong when the secret is %j, so the channel pauses instead of losing the e-mail',
    async (secret) => {
      const fetchMock = vi.fn<typeof fetch>()
      const sender = new CloudflareWorkerMailSender({ ...BASE_CONFIG, secret }, fetchMock)

      const error = await sender.send(SAMPLE_REQUEST).catch((err: unknown) => err)

      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe('CLOUDFLARE_EMAIL_NOTIFY_SECRET is not configured')
      expect(error).toMatchObject({ kind: 'refused' })
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it.each([
    [422, 'rejected'],
    [401, 'refused'],
    [429, 'unavailable'],
    [502, 'unavailable'],
  ])('turns HTTP %i of the relay into the error that says "%s"', async (status, kind) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse(status, { message: 'Reason' }))

    const error = await new CloudflareWorkerMailSender(BASE_CONFIG, fetchMock)
      .send(SAMPLE_REQUEST)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(MailProviderError)
    expect(error).toMatchObject({ kind, message: `Cloudflare Email Worker HTTP ${status}: Reason` })
  })
})
