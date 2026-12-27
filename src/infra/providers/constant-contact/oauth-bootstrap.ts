import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomBytes } from 'node:crypto'
import { ok, err, Result } from '@common/utils/result'

/**
 * The pieces of the one-time OAuth Authorization Code bootstrap
 * (scripts/ctct-auth.ts), kept here so each guarantee is a test: a random
 * single-use state, a callback listener bound to loopback only, rejection of a
 * wrong state, a missing code, a provider error and a replay, and a timeout
 * that always closes the listener. Nothing here ever logs or echoes the code.
 */
export const CTCT_AUTHORIZE_URL = 'https://authz.constantcontact.com/oauth2/default/v1/authorize'
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

export function newOAuthState(): string {
  return randomBytes(32).toString('base64url')
}

export function buildAuthorizeUrl(params: { clientId: string; redirectUri: string; state: string }): string {
  const query = new URLSearchParams({
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    response_type: 'code',
    scope: 'contact_data offline_access',
    state: params.state,
  })
  return `${CTCT_AUTHORIZE_URL}?${query.toString()}`
}

export interface LoopbackRedirect {
  host: string
  port: number
  path: string
}

/** Only `http://<loopback>:<port>/<path>`: the code must never travel to, or be served from, anywhere else. */
export function parseLoopbackRedirect(redirectUri: string): Result<LoopbackRedirect, string> {
  let url: URL
  try {
    url = new URL(redirectUri)
  } catch {
    return err('redirect_uri is not a URL')
  }

  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname) || url.port === '') {
    return err('redirect_uri must be http://127.0.0.1:<port>/<path> (loopback, explicit port)')
  }

  return ok({ host: bindAddress(url.hostname), port: Number(url.port), path: url.pathname })
}

/** The address to bind for a loopback hostname; `localhost` is pinned to IPv4 so it cannot resolve elsewhere. */
function bindAddress(hostname: string): string {
  return hostname === '[::1]' ? '::1' : '127.0.0.1'
}

export type CallbackOutcome = { status: 200; code: string } | { status: 400 | 404; error: string }

/** Single use: the first valid callback consumes it; anything invalid leaves it unconsumed. */
export function createCallbackHandler(params: {
  expectedState: string
  path: string
}): (requestPath: string) => CallbackOutcome {
  let used = false

  return (requestPath) => {
    const [pathname, rawQuery = ''] = requestPath.split('?', 2)
    if (pathname !== params.path) return { status: 404, error: 'not_found' }
    if (used) return { status: 400, error: 'callback_already_used' }

    const query = new URLSearchParams(rawQuery)
    const rejected = rejectCallback(query, params.expectedState)
    if (rejected) return { status: 400, error: rejected }

    used = true
    return { status: 200, code: query.get('code') as string }
  }
}

function rejectCallback(query: URLSearchParams, expectedState: string): string | null {
  if (query.get('state') !== expectedState) return 'invalid_state'
  if (query.has('error')) return 'authorization_denied'
  return query.get('code') ? null : 'missing_code'
}

export interface PendingAuthorization {
  /** The port actually bound (useful when the redirect URI says 0, as in tests). */
  port: Promise<number>
  code: Promise<Result<string, string>>
}

/** Listens on loopback for exactly one valid callback, or until `timeoutMs`; always closes. */
export function awaitAuthorizationCode(params: {
  redirectUri: string
  state: string
  timeoutMs: number
}): PendingAuthorization {
  const redirect = parseLoopbackRedirect(params.redirectUri)
  if (!redirect.success) {
    return { port: Promise.resolve(0), code: Promise.resolve(err(redirect.error)) }
  }

  const handle = createCallbackHandler({ expectedState: params.state, path: redirect.value.path })
  return listenOnce(redirect.value, handle, params.timeoutMs)
}

/** The browser only ever sees a fixed phrase or an error code — never the code or the state. */
function respond(outcome: CallbackOutcome, res: ServerResponse): CallbackOutcome {
  res.writeHead(outcome.status, { 'Content-Type': 'text/plain; charset=utf-8' })
  res.end(outcome.status === 200 ? 'Autorizado. Pode fechar esta aba.' : `Recusado: ${outcome.error}`)
  return outcome
}

function listenFailure(error: NodeJS.ErrnoException): string {
  return error.code === 'EADDRINUSE' ? 'port_in_use' : 'listen_failed'
}

function listenOnce(
  redirect: LoopbackRedirect,
  handle: (requestPath: string) => CallbackOutcome,
  timeoutMs: number,
): PendingAuthorization {
  let resolvePort: (port: number) => void = () => {}
  const port = new Promise<number>((resolve) => (resolvePort = resolve))

  const code = new Promise<Result<string, string>>((resolve) => {
    const server: Server = createServer((req, res) => {
      const outcome = respond(handle(req.url ?? '/'), res)
      if (outcome.status === 200) finish(ok(outcome.code))
    })
    const timer = setTimeout(finish, timeoutMs, err('timeout'))

    function finish(result: Result<string, string>): void {
      clearTimeout(timer)
      server.close()
      server.closeAllConnections()
      resolve(result)
    }

    server.on('error', (error) => {
      resolvePort(0)
      finish(err(listenFailure(error)))
    })
    server.listen(redirect.port, redirect.host, () => {
      resolvePort((server.address() as AddressInfo).port)
    })
  })

  return { port, code }
}
