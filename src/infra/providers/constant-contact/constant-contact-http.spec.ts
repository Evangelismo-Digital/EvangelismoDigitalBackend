import { describe, expect, it } from 'vitest'
import { AxiosError } from 'axios'
import {
  CTCT_HTTP_DEFAULTS,
  headerValue,
  parseRetryAfter,
  safeErrorKeys,
  transportFailure,
} from './constant-contact-http'

const NOW = Date.parse('2026-12-21T12:00:00Z')
const HOUR_MS = 3_600_000

describe('CTCT_HTTP_DEFAULTS', () => {
  it('never follows a redirect and hands every status to the classifier', () => {
    expect(CTCT_HTTP_DEFAULTS.maxRedirects).toBe(0)
    expect(CTCT_HTTP_DEFAULTS.validateStatus()).toBe(true)
  })
})

describe('transportFailure', () => {
  it.each(['ECONNABORTED', 'ETIMEDOUT'])('an axios %s is a timeout', (code) => {
    const error = transportFailure(new AxiosError('boom', code))

    expect(error.reason).toBe('timeout')
  })

  it.each(['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET'])('an axios %s is a network error', (code) => {
    expect(transportFailure(new AxiosError('boom', code)).reason).toBe('network_error')
  })

  it('an axios error without a code is a network error', () => {
    expect(transportFailure(new AxiosError('boom')).reason).toBe('network_error')
  })

  it('a non-axios error carrying a timeout code is still only a network error', () => {
    const plain = Object.assign(new Error('boom'), { code: 'ETIMEDOUT' })

    expect(transportFailure(plain).reason).toBe('network_error')
  })

  it('drops the thrown error: no cause, no message from it', () => {
    const error = transportFailure(new AxiosError('secret-bearer-token', 'ETIMEDOUT'))

    expect(error.cause).toBeUndefined()
    expect(error.message).not.toContain('secret-bearer-token')
  })
})

describe('parseRetryAfter — delta-seconds (RFC 7231 §7.1.3)', () => {
  it('reads whole seconds as milliseconds', () => {
    expect(parseRetryAfter('120', NOW)).toBe(120_000)
  })

  it('reads a single digit', () => {
    expect(parseRetryAfter('7', NOW)).toBe(7_000)
  })

  it('tolerates surrounding whitespace', () => {
    expect(parseRetryAfter('  30 ', NOW)).toBe(30_000)
  })

  it('caps the delay at one hour', () => {
    expect(parseRetryAfter('7200', NOW)).toBe(HOUR_MS)
  })

  it('keeps exactly one hour as is', () => {
    expect(parseRetryAfter('3600', NOW)).toBe(HOUR_MS)
  })

  it('treats zero as "no delay"', () => {
    expect(parseRetryAfter('0', NOW)).toBeUndefined()
  })

  it.each(['12abc', 'abc12', '1.5', '-5', '+5'])('rejects the malformed value %s', (value) => {
    expect(parseRetryAfter(value, NOW)).toBeUndefined()
  })

  it('treats a number of seconds beyond what a double holds as invalid, not as the cap', () => {
    expect(parseRetryAfter('9'.repeat(400), NOW)).toBeUndefined()
  })
})

describe('parseRetryAfter — HTTP-date', () => {
  it('reads a future date as the delay from now', () => {
    expect(parseRetryAfter('Mon, 21 Dec 2026 12:02:00 GMT', NOW)).toBe(120_000)
  })

  it('reads a date that starts with digits as a date, not as seconds', () => {
    expect(parseRetryAfter('21 Dec 2026 12:02:00 GMT', NOW)).toBe(120_000)
  })

  it('reads a date that ends with digits (numeric zone) as a date, not as seconds', () => {
    expect(parseRetryAfter('Mon, 21 Dec 2026 12:01:00 +0000', NOW)).toBe(60_000)
  })

  it('caps a far-future date at one hour', () => {
    expect(parseRetryAfter('Tue, 22 Dec 2026 12:00:00 GMT', NOW)).toBe(HOUR_MS)
  })

  it('ignores a date in the past', () => {
    expect(parseRetryAfter('Mon, 21 Dec 2026 11:59:00 GMT', NOW)).toBeUndefined()
  })

  it('ignores a date equal to now', () => {
    expect(parseRetryAfter('Mon, 21 Dec 2026 12:00:00 GMT', NOW)).toBeUndefined()
  })

  it('ignores an unparseable date', () => {
    expect(parseRetryAfter('tomorrow-ish', NOW)).toBeUndefined()
  })
})

describe('parseRetryAfter — absent values', () => {
  it.each([undefined, null, 120, ['120']])('ignores a non-string header (%s)', (value) => {
    expect(parseRetryAfter(value, NOW)).toBeUndefined()
  })

  it.each(['', '   '])('ignores a blank header (%j)', (value) => {
    expect(parseRetryAfter(value, NOW)).toBeUndefined()
  })
})

describe('safeErrorKeys', () => {
  it('keeps only machine error_keys, in order, and discards the free text', () => {
    const body = [
      { error_key: 'contacts.api.validation.error', error_message: 'Email jane@example.com is invalid' },
      { error_key: 'contacts.api.conflict' },
    ]

    expect(safeErrorKeys(body)).toEqual(['contacts.api.validation.error', 'contacts.api.conflict'])
  })

  it('drops keys that are not a safe token', () => {
    const body = [
      { error_key: 'has space' },
      { error_key: 'jane@example.com' },
      { error_key: '' },
      { error_key: 'x'.repeat(101) },
      { error_key: 'ok_key-1.A' },
    ]

    expect(safeErrorKeys(body)).toEqual(['ok_key-1.A'])
  })

  it('keeps a key of exactly 100 characters', () => {
    expect(safeErrorKeys([{ error_key: 'k'.repeat(100) }])).toEqual(['k'.repeat(100)])
  })

  it('drops non-string keys and non-object entries', () => {
    const body = [null, 'error_key', 42, { error_key: 42 }, { error_key: ['a'] }, { other: 'a' }, { error_key: 'kept' }]

    expect(safeErrorKeys(body)).toEqual(['kept'])
  })

  it('ignores an error_key carried by a non-object (function) entry', () => {
    const callable = Object.assign(() => undefined, { error_key: 'from_function' })

    expect(safeErrorKeys([callable, { error_key: 'kept' }])).toEqual(['kept'])
  })

  it('keeps at most five keys', () => {
    const body = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((key) => ({ error_key: key }))

    expect(safeErrorKeys(body)).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('counts the limit of five after filtering out unsafe keys', () => {
    const body = [{ error_key: 'bad key' }, ...['a', 'b', 'c', 'd', 'e'].map((key) => ({ error_key: key }))]

    expect(safeErrorKeys(body)).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it.each([[[]], [[{ error_key: 'bad key' }]], [[null]]])('is undefined when no key survives (%j)', (body) => {
    expect(safeErrorKeys(body)).toBeUndefined()
  })

  it.each([undefined, null, 'contacts.api.error', { error_key: 'a' }])(
    'is undefined for a non-array body (%j)',
    (body) => {
      expect(safeErrorKeys(body)).toBeUndefined()
    },
  )
})

describe('headerValue', () => {
  it('reads a header by its exact name', () => {
    expect(headerValue({ 'retry-after': '30' }, 'retry-after')).toBe('30')
  })

  it('is undefined for a missing header', () => {
    expect(headerValue({ 'retry-after': '30' }, 'x-other')).toBeUndefined()
  })

  it.each([undefined, null, '', 'retry-after: 30', 0])('is undefined when there are no headers (%j)', (headers) => {
    expect(headerValue(headers, 'length')).toBeUndefined()
  })
})
