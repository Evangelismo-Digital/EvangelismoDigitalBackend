import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  buildHttpDispatchError,
  buildHttpSentMessageInfo,
  createPermanentMailError,
  extractRetryAfterMs,
  isPermanentHttpStatus,
  isPermanentMailHttpError,
  isProviderQuotaError,
  readHttpErrorDetail,
  sanitizeMailSubject,
} from './http-mail-helpers'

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

  describe('isPermanentHttpStatus', () => {
    it('treats 4xx statuses as permanent except 402, 408, and 429', () => {
      expect(isPermanentHttpStatus(200)).toBe(false)
      expect(isPermanentHttpStatus(399)).toBe(false)
      expect(isPermanentHttpStatus(400)).toBe(true)
      expect(isPermanentHttpStatus(401)).toBe(true)
      expect(isPermanentHttpStatus(402)).toBe(false)
      expect(isPermanentHttpStatus(403)).toBe(true)
      expect(isPermanentHttpStatus(404)).toBe(true)
      expect(isPermanentHttpStatus(408)).toBe(false)
      expect(isPermanentHttpStatus(422)).toBe(true)
      expect(isPermanentHttpStatus(429)).toBe(false)
      expect(isPermanentHttpStatus(499)).toBe(true)
      expect(isPermanentHttpStatus(500)).toBe(false)
      expect(isPermanentHttpStatus(503)).toBe(false)
    })
  })

  describe('isPermanentMailHttpError', () => {
    it('returns false for non-objects and null', () => {
      expect(isPermanentMailHttpError(null)).toBe(false)
      expect(isPermanentMailHttpError(undefined)).toBe(false)
      expect(isPermanentMailHttpError('550')).toBe(false)
      expect(isPermanentMailHttpError(550)).toBe(false)
      expect(isPermanentMailHttpError(true)).toBe(false)
    })

    it('returns true only when responseCode is a number in [500, 600)', () => {
      expect(isPermanentMailHttpError({})).toBe(false)
      expect(isPermanentMailHttpError({ responseCode: '550' })).toBe(false)
      expect(isPermanentMailHttpError({ responseCode: 499 })).toBe(false)
      expect(isPermanentMailHttpError({ responseCode: 500 })).toBe(true)
      expect(isPermanentMailHttpError({ responseCode: 550 })).toBe(true)
      expect(isPermanentMailHttpError({ responseCode: 599 })).toBe(true)
      expect(isPermanentMailHttpError({ responseCode: 600 })).toBe(false)
      expect(isPermanentMailHttpError({ responseCode: 601 })).toBe(false)
    })
  })

  describe('isProviderQuotaError', () => {
    it('returns false for primitives, null, and non-quota objects', () => {
      expect(isProviderQuotaError(null)).toBe(false)
      expect(isProviderQuotaError(undefined)).toBe(false)
      expect(isProviderQuotaError('quota')).toBe(false)
      expect(isProviderQuotaError(402)).toBe(false)
      expect(isProviderQuotaError({})).toBe(false)
      expect(isProviderQuotaError({ isQuotaExceeded: false })).toBe(false)
      expect(isProviderQuotaError({ isQuotaExceeded: 'true' })).toBe(false)
    })

    it('detects direct and nested cause/originalError quota flags', () => {
      expect(isProviderQuotaError({ isQuotaExceeded: true })).toBe(true)
      expect(isProviderQuotaError({ cause: { isQuotaExceeded: true } })).toBe(true)
      expect(isProviderQuotaError({ originalError: { isQuotaExceeded: true } })).toBe(true)
      expect(isProviderQuotaError({ cause: { originalError: { isQuotaExceeded: true } } })).toBe(true)
      expect(isProviderQuotaError({ cause: { isQuotaExceeded: false }, originalError: null })).toBe(false)
    })
  })

  describe('extractRetryAfterMs', () => {
    it('returns undefined for primitives, null, invalid types, and non-positive values', () => {
      expect(extractRetryAfterMs(null)).toBeUndefined()
      expect(extractRetryAfterMs(undefined)).toBeUndefined()
      expect(extractRetryAfterMs('5000')).toBeUndefined()
      expect(extractRetryAfterMs(5000)).toBeUndefined()
      expect(extractRetryAfterMs({})).toBeUndefined()
      expect(extractRetryAfterMs({ retryAfterMs: 0 })).toBeUndefined()
      expect(extractRetryAfterMs({ retryAfterMs: -100 })).toBeUndefined()
      expect(extractRetryAfterMs({ retryAfterMs: '5000' })).toBeUndefined()
    })

    it('extracts positive retryAfterMs directly or from cause/originalError', () => {
      expect(extractRetryAfterMs({ retryAfterMs: 5_000 })).toBe(5_000)
      expect(extractRetryAfterMs({ cause: { retryAfterMs: 3_000 } })).toBe(3_000)
      expect(extractRetryAfterMs({ originalError: { retryAfterMs: 4_000 } })).toBe(4_000)
      expect(extractRetryAfterMs({ cause: { retryAfterMs: 3_000 }, originalError: { retryAfterMs: 4_000 } })).toBe(
        3_000,
      )
      expect(extractRetryAfterMs({ cause: {}, originalError: {} })).toBeUndefined()
    })
  })

  describe('createPermanentMailError', () => {
    it('creates an Error tagged with responseCode 550', () => {
      const error = createPermanentMailError('Missing secret')

      expect(error).toBeInstanceOf(Error)
      expect(error.message).toBe('Missing secret')
      expect(error.responseCode).toBe(550)
      expect(isPermanentMailHttpError(error)).toBe(true)
    })
  })

  describe('readHttpErrorDetail', () => {
    it('prefers string message, falls back to string code, and returns empty string otherwise', async () => {
      expect(await readHttpErrorDetail(makeResponse(400, { message: 'Bad email', code: 'invalid_param' }))).toBe(
        'Bad email',
      )
      expect(await readHttpErrorDetail(makeResponse(400, { message: 123, code: 'invalid_param' }))).toBe(
        'invalid_param',
      )
      expect(await readHttpErrorDetail(makeResponse(402, { code: 'not_enough_credits' }))).toBe('not_enough_credits')
      expect(await readHttpErrorDetail(makeResponse(500, { code: 500 }))).toBe('')
      expect(await readHttpErrorDetail(makeResponse(500, {}))).toBe('')
      expect(await readHttpErrorDetail(makeResponse(502, 'plain text error'))).toBe('')
    })
  })

  describe('buildHttpDispatchError', () => {
    it('builds detailed permanent error message without quota or retryAfterMs flags', async () => {
      const err = await buildHttpDispatchError('Brevo API', makeResponse(400, { message: 'Invalid email' }))

      expect(err.message).toBe('Brevo API HTTP 400: Invalid email')
      expect(err.statusCode).toBe(400)
      expect(err.responseCode).toBe(550)
      expect(err.isQuotaExceeded).toBeUndefined()
      expect('retryAfterMs' in err).toBe(false)
    })

    it('omits detail suffix when response body has no string message or code', async () => {
      const err = await buildHttpDispatchError('Brevo API', makeResponse(500, 'not json'))

      expect(err.message).toBe('Brevo API HTTP 500')
      expect(err.statusCode).toBe(500)
      expect(err.responseCode).toBeUndefined()
      expect(err.isQuotaExceeded).toBeUndefined()
    })

    it('marks HTTP 402 and quota-matching HTTP 429 as quota errors, ignoring quota keywords on other statuses', async () => {
      const err402 = await buildHttpDispatchError('Brevo API', makeResponse(402, {}))
      expect(err402.isQuotaExceeded).toBe(true)
      expect(err402.responseCode).toBeUndefined()

      const err400QuotaText = await buildHttpDispatchError('Brevo API', makeResponse(400, { message: 'daily quota' }))
      expect(err400QuotaText.isQuotaExceeded).toBeUndefined()

      const err500QuotaText = await buildHttpDispatchError(
        'Brevo API',
        makeResponse(500, { message: 'credit limit_reached' }),
      )
      expect(err500QuotaText.isQuotaExceeded).toBeUndefined()

      const err429RateLimit = await buildHttpDispatchError('Brevo API', makeResponse(429, { message: 'Slow down' }))
      expect(err429RateLimit.isQuotaExceeded).toBeUndefined()

      for (const detail of ['QUOTA exceeded', 'not_enough_credits', 'daily cap', 'credit exhausted', 'limit_reached']) {
        const err429Quota = await buildHttpDispatchError('Brevo API', makeResponse(429, { message: detail }))
        expect(err429Quota.isQuotaExceeded).toBe(true)
      }
    })

    it('parses Retry-After numeric seconds and HTTP dates with exact boundary handling', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-12-30T12:00:00.000Z'))

      const paddedSeconds = await buildHttpDispatchError(
        'Brevo API',
        makeResponse(429, {}, { 'Retry-After': '  120  ' }),
      )
      expect(paddedSeconds.retryAfterMs).toBe(120_000)

      const zeroSeconds = await buildHttpDispatchError('Brevo API', makeResponse(429, {}, { 'Retry-After': '0' }))
      expect(zeroSeconds.retryAfterMs).toBeUndefined()

      const prefixGarbage = await buildHttpDispatchError(
        'Brevo API',
        makeResponse(429, {}, { 'Retry-After': 'abc120' }),
      )
      expect(prefixGarbage.retryAfterMs).toBeUndefined()

      const suffixGarbage = await buildHttpDispatchError(
        'Brevo API',
        makeResponse(429, {}, { 'Retry-After': '120abc' }),
      )
      expect(suffixGarbage.retryAfterMs).toBeUndefined()

      const invalidDate = await buildHttpDispatchError(
        'Brevo API',
        makeResponse(429, {}, { 'Retry-After': 'not-a-date' }),
      )
      expect(invalidDate.retryAfterMs).toBeUndefined()

      const futureDate = await buildHttpDispatchError(
        'Brevo API',
        makeResponse(429, {}, { 'Retry-After': 'Wed, 30 Dec 2026 12:05:00 GMT' }),
      )
      expect(futureDate.retryAfterMs).toBe(300_000)

      const exactNowDate = await buildHttpDispatchError(
        'Brevo API',
        makeResponse(429, {}, { 'Retry-After': 'Wed, 30 Dec 2026 12:00:00 GMT' }),
      )
      expect(exactNowDate.retryAfterMs).toBeUndefined()

      const pastDate = await buildHttpDispatchError(
        'Brevo API',
        makeResponse(429, {}, { 'Retry-After': 'Wed, 30 Dec 2026 11:55:00 GMT' }),
      )
      expect(pastDate.retryAfterMs).toBeUndefined()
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
