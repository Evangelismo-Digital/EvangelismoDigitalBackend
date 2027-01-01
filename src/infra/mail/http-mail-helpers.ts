import type { SentMessageInfo } from '@infra/mail/interfaces/mail-sender.interface'
import { MailProviderError, type MailRefusalKind } from '@infra/mail/errors/mail-provider-error'
import { HTTP_STATUS } from '@common/constants/http-status'

const BETWEEN_WORDS = /([\s"'<>]+)/
const QUOTA_DETAIL = /quota|credit|daily|limit_reached/i

/** By error code first: Brevo documents "out of credits" and "wrong key" under status 400 too. */
const KIND_BY_CODE: ReadonlyMap<string, MailRefusalKind> = new Map([
  ['duplicate_parameter', 'duplicate'],
  ['request already processed', 'duplicate'],
  ['not_enough_credits', 'quota'],
  ['insufficient credits', 'quota'],
  ['unauthorized', 'refused'],
  ['permission_denied', 'refused'],
  ['account_under_validation', 'refused'],
  ['authentication failed', 'refused'],
  ['api-key not found', 'refused'],
  // "Submitted too frequently": the same request may pass in a moment.
  ['duplicate_request', 'unavailable'],
])

const KIND_BY_STATUS: ReadonlyMap<number, MailRefusalKind> = new Map([
  [401, 'refused'],
  [402, 'quota'],
  [403, 'refused'],
  [404, 'refused'],
  [405, 'refused'],
  [408, 'unavailable'],
])

const isClientError = (status: number) => Math.floor(status / 100) === 4

export function sanitizeMailSubject(subject: string): string {
  return subject.replaceAll('\r', ' ').replaceAll('\n', ' ').trim()
}

function kindOf(status: number, code: string, message: string): MailRefusalKind {
  const known = KIND_BY_CODE.get(code.toLowerCase()) ?? KIND_BY_STATUS.get(status)
  if (known) return known
  if (status === HTTP_STATUS.TOO_MANY_REQUESTS) {
    return QUOTA_DETAIL.test(`${code} ${message}`) ? 'quota' : 'unavailable'
  }
  return isClientError(status) ? 'rejected' : 'unavailable'
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined
  const seconds = Number(header)
  const waitMs = Number.isNaN(seconds) ? Date.parse(header) - Date.now() : seconds * 1_000
  return waitMs > 0 ? waitMs : undefined
}

async function readRefusal(response: Response): Promise<{ code: string; message: string }> {
  const text = (value: unknown) => (typeof value === 'string' ? value : '')
  try {
    const body = (await response.json()) as { code?: unknown; message?: unknown } | null
    return { code: text(body?.code), message: text(body?.message) }
  } catch {
    return { code: '', message: '' }
  }
}

function withoutAddresses(text: string): string {
  const words = text.split(BETWEEN_WORDS)
  return words.map((word) => (word.includes('@') ? '[e-mail]' : word)).join('')
}

/** The provider's own words may quote the recipient, and this message goes to logs and Sentry. */
export async function buildMailProviderError(provider: string, response: Response): Promise<MailProviderError> {
  const { code, message } = await readRefusal(response)
  const detail = withoutAddresses([code, message].filter(Boolean).join(' '))
  const answer = `${provider} HTTP ${response.status}`
  return new MailProviderError(
    detail ? `${answer}: ${detail}` : answer,
    kindOf(response.status, code, message),
    parseRetryAfterMs(response.headers.get('retry-after')),
  )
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
