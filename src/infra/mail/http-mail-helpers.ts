import type { SentMessageInfo } from '@infra/mail/interfaces/mail-sender.interface'

const HTTP_PERMANENT_CLIENT_MIN = 400
const HTTP_PERMANENT_CLIENT_MAX = 500
const HTTP_PAYMENT_REQUIRED = 402
const HTTP_REQUEST_TIMEOUT = 408
const HTTP_TOO_MANY_REQUESTS = 429
const PERMANENT_SMTP_EQUIVALENT_CODE = 550
const QUOTA_DETAIL_PATTERN = /quota|credit|daily|limit_reached|not_enough_credits/i

export interface HttpMailDispatchError extends Error {
  statusCode?: number
  responseCode?: number
  isQuotaExceeded?: boolean
  retryAfterMs?: number
}

export function sanitizeMailSubject(subject: string): string {
  return subject.replaceAll('\r', ' ').replaceAll('\n', ' ').trim()
}

export function isPermanentHttpStatus(status: number): boolean {
  return (
    status >= HTTP_PERMANENT_CLIENT_MIN &&
    status < HTTP_PERMANENT_CLIENT_MAX &&
    status !== HTTP_PAYMENT_REQUIRED &&
    status !== HTTP_REQUEST_TIMEOUT &&
    status !== HTTP_TOO_MANY_REQUESTS
  )
}

export function isPermanentMailHttpError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const code = (error as HttpMailDispatchError).responseCode
  return typeof code === 'number' && code >= 500 && code < 600
}

function unwrapErrorCandidate(
  error: unknown,
): (HttpMailDispatchError & { cause?: unknown; originalError?: unknown }) | null {
  return typeof error === 'object' && error !== null
    ? (error as HttpMailDispatchError & { cause?: unknown; originalError?: unknown })
    : null
}

function isQuotaHttpResponse(status: number, detail: string): boolean {
  if (status === HTTP_PAYMENT_REQUIRED) return true
  return status === HTTP_TOO_MANY_REQUESTS && QUOTA_DETAIL_PATTERN.test(detail)
}

export function isProviderQuotaError(error: unknown): boolean {
  const candidate = unwrapErrorCandidate(error)
  if (!candidate) return false
  if (candidate.isQuotaExceeded === true) return true
  return isProviderQuotaError(candidate.cause) || isProviderQuotaError(candidate.originalError)
}

export function extractRetryAfterMs(error: unknown): number | undefined {
  const candidate = unwrapErrorCandidate(error)
  if (!candidate) return undefined
  if (typeof candidate.retryAfterMs === 'number' && candidate.retryAfterMs > 0) return candidate.retryAfterMs
  return extractRetryAfterMs(candidate.cause) ?? extractRetryAfterMs(candidate.originalError)
}

export function createPermanentMailError(message: string): HttpMailDispatchError {
  const error = new Error(message) as HttpMailDispatchError
  error.responseCode = PERMANENT_SMTP_EQUIVALENT_CODE
  return error
}

function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined
  const trimmed = headerValue.trim()
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed)
    return seconds > 0 ? seconds * 1_000 : undefined
  }
  const dateMs = Date.parse(trimmed)
  if (Number.isNaN(dateMs)) return undefined
  const delta = dateMs - Date.now()
  return delta > 0 ? delta : undefined
}

export async function readHttpErrorDetail(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as { message?: unknown; code?: unknown }
    if (typeof data.message === 'string') return data.message
    if (typeof data.code === 'string') return data.code
    return ''
  } catch {
    return ''
  }
}

export async function buildHttpDispatchError(providerName: string, response: Response): Promise<HttpMailDispatchError> {
  const detail = await readHttpErrorDetail(response)
  const suffix = detail ? `: ${detail}` : ''
  const error = new Error(`${providerName} HTTP ${response.status}${suffix}`) as HttpMailDispatchError
  error.statusCode = response.status
  if (isPermanentHttpStatus(response.status)) {
    error.responseCode = PERMANENT_SMTP_EQUIVALENT_CODE
  }
  if (isQuotaHttpResponse(response.status, detail)) {
    error.isQuotaExceeded = true
  }
  const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'))
  if (retryAfterMs !== undefined) {
    error.retryAfterMs = retryAfterMs
  }
  return error
}

export async function buildHttpSentMessageInfo(
  providerName: string,
  response: Response,
  from: string,
  to: string,
): Promise<SentMessageInfo> {
  let messageId = ''
  try {
    const data = (await response.json()) as { messageId?: unknown }
    if (typeof data.messageId === 'string') messageId = data.messageId
  } catch {
    // Response body is optional on 2xx; empty messageId still preserves the contract.
  }

  return {
    messageId,
    envelope: { from, to: [to] },
    accepted: [to],
    rejected: [],
    pending: [],
    response: `${response.status} ${providerName}`,
    envelopeTime: 0,
    messageTime: 0,
    messageSize: 0,
  }
}
