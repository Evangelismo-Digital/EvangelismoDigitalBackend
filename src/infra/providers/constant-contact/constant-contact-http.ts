import { isAxiosError } from 'axios'
import { ConstantContactError } from './errors/constant-contact-error'

/**
 * Shared, provider-specific HTTP plumbing for the OAuth and API clients.
 *
 * Both clients run axios with `validateStatus: () => true` and `maxRedirects: 0`,
 * so every status reaches the classifier (a redirect is never followed with the
 * bearer token attached) and only transport failures are thrown.
 */
export const CTCT_HTTP_DEFAULTS = {
  maxRedirects: 0,
  validateStatus: () => true,
} as const

const TIMEOUT_CODES = new Set(['ECONNABORTED', 'ETIMEDOUT'])
/** Ceiling for a provider-sent Retry-After; anything longer becomes a delayed job anyway. */
const RETRY_AFTER_MAX_MS = 60 * 60 * 1000
const ERROR_KEY = /^[A-Za-z0-9._-]{1,100}$/
const MAX_ERROR_KEYS = 5

/** A thrown request: timeout or network. The axios error itself is dropped. */
export function transportFailure(error: unknown): ConstantContactError {
  const code = isAxiosError(error) ? error.code : undefined
  return new ConstantContactError(code && TIMEOUT_CODES.has(code) ? 'timeout' : 'network_error')
}

/** Retry-After as delta-seconds or an HTTP date; `undefined` when absent, invalid or not in the future. */
export function parseRetryAfter(value: unknown, nowMs: number): number | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined

  const trimmed = value.trim()
  const ms = /^\d+$/.test(trimmed) ? Number(trimmed) * 1000 : Date.parse(trimmed) - nowMs
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, RETRY_AFTER_MAX_MS) : undefined
}

/** Machine-readable `error_key`s from a Constant Contact error body; free text is discarded. */
export function safeErrorKeys(data: unknown): string[] | undefined {
  if (!Array.isArray(data)) return undefined

  const keys = data
    .map((entry: unknown) =>
      entry && typeof entry === 'object' ? (entry as { error_key?: unknown }).error_key : undefined,
    )
    .filter((key): key is string => typeof key === 'string' && ERROR_KEY.test(key))
    .slice(0, MAX_ERROR_KEYS)

  return keys.length > 0 ? keys : undefined
}

export function headerValue(headers: unknown, name: string): unknown {
  return headers && typeof headers === 'object' ? (headers as Record<string, unknown>)[name] : undefined
}
