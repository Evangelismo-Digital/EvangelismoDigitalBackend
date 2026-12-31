export const FORWARDED_HEADER = 'X-Apologetia-Forwarded'
export const NOTIFY_SECRET_HEADER = 'X-Notify-Secret'

const SENDER_EMAIL = 'equipe@apologetia.com.br'
const SENDER_NAME = 'ApologetIA'
const MAX_BODY_BYTES = 262_144
const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export interface SendEmailPayload {
  from: { email: string; name: string }
  to: string[]
  replyTo?: string
  subject: string
  html: string
  text: string
}

export interface SendEmailBinding {
  send(message: SendEmailPayload): Promise<{ messageId: string }>
}

export interface EmailWorkerEnv {
  STAFF_DESTINATIONS?: string
  NOTIFY_SECRET?: string
  EMAIL?: SendEmailBinding
}

export interface InboundEmailMessage {
  readonly from: string
  readonly to: string
  readonly headers: Headers
  forward(rcptTo: string, headers?: Headers): Promise<void>
  setReject(reason: string): void
}

export interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void
  passThroughOnException(): void
}

interface RelayRequestPayload {
  replyTo?: string
  subject: string
  html: string
  text: string
}

function constantTimeEquals(a: string, b: string): boolean {
  const enc = new TextEncoder()
  const bufA = enc.encode(a)
  const bufB = enc.encode(b)
  if (bufA.length !== bufB.length || bufA.length === 0) return false
  let diff = 0
  for (let i = 0; i < bufA.length; i += 1) {
    diff |= bufA[i] ^ bufB[i]
  }
  return diff === 0
}

function parseDestinations(raw: string | undefined, selfRecipient?: string): string[] {
  if (!raw) return []
  const selfLower = selfRecipient?.trim().toLowerCase()
  const seen = new Set<string>()
  const result: string[] = []

  for (const part of raw.split(',')) {
    const email = part.trim()
    if (!email) continue
    const lower = email.toLowerCase()
    if (lower === selfLower || seen.has(lower)) continue
    seen.add(lower)
    result.push(email)
  }

  return result
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function sanitizeSubject(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[\r\n]+/g, ' ').trim().slice(0, 998)
}

function parseRelayPayload(raw: unknown): RelayRequestPayload | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>

  const subject = sanitizeSubject(obj.subject)
  const html = typeof obj.html === 'string' ? obj.html.trim() : ''
  const text = typeof obj.text === 'string' ? obj.text.trim() : ''
  const rawReplyTo = typeof obj.replyTo === 'string' ? obj.replyTo.trim() : ''

  if (!subject || !html || !text) {
    return null
  }
  if (rawReplyTo && !SIMPLE_EMAIL_RE.test(rawReplyTo)) {
    return null
  }

  return {
    ...(rawReplyTo ? { replyTo: rawReplyTo } : {}),
    subject,
    html,
    text,
  }
}

const worker = {
  async fetch(
    request: Request,
    env: EmailWorkerEnv,
    _ctx: WorkerExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname !== '/send') {
      return jsonResponse({ success: false, message: 'Not found' }, 404)
    }

    if (request.method !== 'POST') {
      return jsonResponse({ success: false, message: 'Method not allowed' }, 405)
    }

    const expectedSecret = env.NOTIFY_SECRET?.trim() ?? ''
    const providedSecret = request.headers.get(NOTIFY_SECRET_HEADER) ?? ''
    if (!expectedSecret || !constantTimeEquals(providedSecret, expectedSecret)) {
      return jsonResponse({ success: false, message: 'Unauthorized' }, 401)
    }

    const rawText = await request.text()
    if (rawText.length > MAX_BODY_BYTES) {
      return jsonResponse({ success: false, message: 'Payload too large' }, 413)
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(rawText)
    } catch {
      return jsonResponse({ success: false, message: 'Invalid JSON payload' }, 400)
    }

    const payload = parseRelayPayload(parsedJson)
    if (!payload) {
      return jsonResponse({ success: false, message: 'Invalid email payload' }, 400)
    }

    const destinations = parseDestinations(env.STAFF_DESTINATIONS, SENDER_EMAIL)
    if (!env.EMAIL || destinations.length === 0) {
      return jsonResponse({ success: false, message: 'Email service not configured' }, 503)
    }

    const result = await env.EMAIL.send({
      from: { email: SENDER_EMAIL, name: SENDER_NAME },
      to: destinations,
      ...(payload.replyTo ? { replyTo: payload.replyTo } : {}),
      subject: payload.subject,
      html: payload.html,
      text: payload.text,
    })

    return jsonResponse({ success: true, messageId: result.messageId }, 200)
  },

  async email(
    message: InboundEmailMessage,
    env: EmailWorkerEnv,
    _ctx: WorkerExecutionContext,
  ): Promise<void> {
    if (message.headers.get(FORWARDED_HEADER)) {
      console.warn(`[apologetia-email-router] Loop detected for ${message.to}; dropping message.`)
      return
    }

    const destinations = parseDestinations(env.STAFF_DESTINATIONS, message.to)
    if (destinations.length === 0) {
      message.setReject('No valid staff destinations configured for this address.')
      return
    }

    const forwardHeaders = new Headers({ [FORWARDED_HEADER]: '1' })
    const results = await Promise.allSettled(
      destinations.map((destination) => message.forward(destination, forwardHeaders)),
    )

    let delivered = 0
    for (let i = 0; i < results.length; i += 1) {
      const outcome = results[i]
      if (outcome.status === 'fulfilled') {
        delivered += 1
      } else {
        console.error(
          `[apologetia-email-router] Failed forwarding to ${destinations[i]}:`,
          outcome.reason,
        )
      }
    }

    if (delivered === 0) {
      throw new Error('Failed to forward message to any configured staff destination.')
    }
  },
}

export default worker
