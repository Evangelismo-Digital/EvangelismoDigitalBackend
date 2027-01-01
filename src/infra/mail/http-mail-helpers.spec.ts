import { describe, it, expect, vi, afterEach } from 'vitest'
import { MailProviderError, type MailRefusalKind } from '@infra/mail/errors/mail-provider-error'
import { buildHttpSentMessageInfo, buildMailProviderError, sanitizeMailSubject } from './http-mail-helpers'

function makeResponse(status: number, body?: unknown, headers?: Record<string, string>): Response {
  const payload = typeof body === 'string' ? body : body === undefined ? '' : JSON.stringify(body)
  return new Response(payload, {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

describe('http-mail-helpers', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  describe('sanitizeMailSubject', () => {
    it('replaces CR and LF characters with spaces and trims surrounding whitespace', () => {
      expect(sanitizeMailSubject('Hello\rWorld\nTest')).toBe('Hello World Test')
      expect(sanitizeMailSubject('  \r\n  Subject line  \r\n  ')).toBe('Subject line')
    })
  })

  describe('buildMailProviderError', () => {
    const errorFor = (status: number, body?: unknown, headers?: Record<string, string>) =>
      buildMailProviderError('Brevo API', makeResponse(status, body, headers))

    it.each<[MailRefusalKind, number, unknown?]>([
      ['rejected', 400],
      ['rejected', 400, { code: 'invalid_parameter', message: 'daily quota' }],
      ['rejected', 422],
      ['rejected', 499],
      ['refused', 401],
      ['refused', 403],
      ['refused', 404],
      ['refused', 405],
      ['refused', 400, { code: 'unauthorized' }],
      ['refused', 400, { code: 'permission_denied' }],
      ['refused', 400, { code: 'account_under_validation' }],
      ['refused', 400, { code: 'Authentication failed' }],
      ['refused', 400, { code: 'api-key not found' }],
      ['quota', 402],
      ['quota', 400, { code: 'not_enough_credits' }],
      ['quota', 400, { code: 'Insufficient credits' }],
      ['quota', 429, { message: 'QUOTA exceeded' }],
      ['quota', 429, { code: 'E_DAILY_LIMIT_EXCEEDED' }],
      ['quota', 429, { message: 'credit exhausted' }],
      ['quota', 429, { message: 'limit_reached' }],
      ['duplicate', 400, { code: 'duplicate_parameter' }],
      ['duplicate', 400, { code: 'Request already processed' }],
      ['unavailable', 400, { code: 'duplicate_request' }],
      ['unavailable', 408],
      ['unavailable', 429, { message: 'Slow down' }],
      ['unavailable', 500, { message: 'credit limit_reached' }],
      ['unavailable', 503],
      ['unavailable', 304, undefined],
    ])('reads "%s" from HTTP %i %j', async (kind, status, body) => {
      const response = { status, headers: new Headers(), json: async () => body } as unknown as Response

      expect((await buildMailProviderError('Brevo API', response)).kind).toBe(kind)
    })

    it('says who answered, the status, and the provider reason when there is one', async () => {
      const error = await errorFor(400, { code: 'invalid_parameter', message: 'Invalid sender' })

      expect(error).toBeInstanceOf(MailProviderError)
      expect(error.name).toBe('MailProviderError')
      expect(error.message).toBe('Brevo API HTTP 400: invalid_parameter Invalid sender')
      expect((await errorFor(400, { message: 'Invalid sender' })).message).toBe('Brevo API HTTP 400: Invalid sender')
      expect((await errorFor(500, { code: 5, message: {} })).message).toBe('Brevo API HTTP 500')
      expect((await errorFor(502, 'not json')).message).toBe('Brevo API HTTP 502')
      expect((await errorFor(500, 'null')).message).toBe('Brevo API HTTP 500')
    })

    it('never repeats the address the provider quotes: this text goes to logs and Sentry', async () => {
      const error = await errorFor(400, {
        message: 'email "maria.souza+x@example.com" is not valid, <joao@example.com>',
      })

      expect(error.message).toBe('Brevo API HTTP 400: email "[e-mail]" is not valid, <[e-mail]>')
    })

    it.each<[string, number | undefined]>([
      ['120', 120_000],
      ['0', undefined],
      ['-5', undefined],
      ['abc120', undefined],
      ['Wed, 30 Dec 2026 12:05:00 GMT', 300_000],
      ['Wed, 30 Dec 2026 12:00:00 GMT', undefined],
      ['Wed, 30 Dec 2026 11:55:00 GMT', undefined],
    ])('reads how long to wait from "Retry-After: %s"', async (header, expected) => {
      vi.useFakeTimers({ now: new Date('2026-12-30T12:00:00.000Z') })

      expect((await errorFor(429, {}, { 'Retry-After': header })).retryAfterMs).toBe(expected)
    })

    it('has no wait without the header', async () => {
      expect((await errorFor(429)).retryAfterMs).toBeUndefined()
    })
  })

  describe('buildHttpSentMessageInfo', () => {
    it('returns full SentMessageInfo contract with parsed messageId', async () => {
      const info = await buildHttpSentMessageInfo(
        'Brevo',
        makeResponse(201, { messageId: '<msg-1@brevo>' }),
        'from@example.com',
        'to@example.com',
      )

      expect(info).toEqual({
        messageId: '<msg-1@brevo>',
        envelope: { from: 'from@example.com', to: ['to@example.com'] },
        accepted: ['to@example.com'],
        rejected: [],
        pending: [],
        response: '201 Brevo',
        envelopeTime: 0,
        messageTime: 0,
        messageSize: 0,
      })
    })

    it('defaults messageId to empty string when response has non-string messageId or invalid JSON', async () => {
      const nonString = await buildHttpSentMessageInfo(
        'CloudflareWorker',
        makeResponse(200, { messageId: 12345 }),
        'from@example.com',
        'to@example.com',
      )
      expect(nonString.messageId).toBe('')
      expect(nonString.response).toBe('200 CloudflareWorker')

      const nonJson = await buildHttpSentMessageInfo(
        'CloudflareWorker',
        makeResponse(202, 'OK'),
        'from@example.com',
        'to@example.com',
      )
      expect(nonJson.messageId).toBe('')
      expect(nonJson.response).toBe('202 CloudflareWorker')
    })
  })
})
