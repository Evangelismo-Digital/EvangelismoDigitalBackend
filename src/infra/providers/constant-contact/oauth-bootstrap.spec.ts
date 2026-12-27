import { afterEach, describe, expect, it, vi } from 'vitest'
import { request } from 'node:http'
import { isErr, isOk } from '@common/utils/result'
import {
  awaitAuthorizationCode,
  buildAuthorizeUrl,
  createCallbackHandler,
  newOAuthState,
  parseLoopbackRedirect,
  CTCT_AUTHORIZE_URL,
} from './oauth-bootstrap'

describe('buildAuthorizeUrl', () => {
  it('URL-encodes every parameter and asks for contact_data plus offline_access', () => {
    const url = new URL(
      buildAuthorizeUrl({ clientId: 'api key/1', redirectUri: 'http://127.0.0.1:8765/callback', state: 's+t' }),
    )

    expect(`${url.origin}${url.pathname}`).toBe(CTCT_AUTHORIZE_URL)
    expect(CTCT_AUTHORIZE_URL).toBe('https://authz.constantcontact.com/oauth2/default/v1/authorize')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'api key/1',
      redirect_uri: 'http://127.0.0.1:8765/callback',
      response_type: 'code',
      scope: 'contact_data offline_access',
      state: 's+t',
    })
  })
})

describe('newOAuthState', () => {
  it('is long, URL-safe and never repeats', () => {
    const states = new Set(Array.from({ length: 50 }, () => newOAuthState()))
    expect(states.size).toBe(50)
    for (const state of states) expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })
})

describe('parseLoopbackRedirect', () => {
  it.each(['http://127.0.0.1:8765/callback', 'http://localhost:8765/cb', 'http://[::1]:9000/x'])(
    'accepts %s',
    (uri) => {
      expect(isOk(parseLoopbackRedirect(uri))).toBe(true)
    },
  )

  it.each([
    ['a public host', 'http://example.com:8765/callback'],
    ['an https URI (no local TLS listener)', 'https://127.0.0.1:8765/callback'],
    ['no explicit port', 'http://127.0.0.1/callback'],
    ['garbage', 'not a url'],
  ])('refuses %s', (_label, uri) => {
    expect(isErr(parseLoopbackRedirect(uri))).toBe(true)
  })
})

describe('createCallbackHandler', () => {
  const handler = () => createCallbackHandler({ expectedState: 'good-state', path: '/callback' })

  it('accepts the matching state once and yields the code', () => {
    const outcome = handler()('/callback?code=abc&state=good-state')
    expect(outcome).toEqual({ status: 200, code: 'abc' })
  })

  it('rejects a replay of the same callback', () => {
    const handle = handler()
    handle('/callback?code=abc&state=good-state')

    expect(handle('/callback?code=abc&state=good-state')).toEqual({ status: 400, error: 'callback_already_used' })
  })

  it.each([
    ['a wrong state', '/callback?code=abc&state=evil', 'invalid_state'],
    ['a missing state', '/callback?code=abc', 'invalid_state'],
    ['a missing code', '/callback?state=good-state', 'missing_code'],
    ['a provider error', '/callback?error=access_denied&state=good-state', 'authorization_denied'],
    ['another path', '/favicon.ico', 'not_found'],
  ])('rejects %s', (_label, path, error) => {
    expect(handler()(path)).toMatchObject({ error })
  })

  it('does not consume the single use on a rejected callback', () => {
    const handle = handler()
    handle('/callback?code=abc&state=evil')

    expect(handle('/callback?code=abc&state=good-state')).toEqual({ status: 200, code: 'abc' })
  })

  it('never echoes the code or the state in a response body', () => {
    const handle = handler()
    for (const path of ['/callback?code=SECRETCODE&state=good-state', '/callback?code=SECRETCODE&state=good-state']) {
      expect(JSON.stringify(handle(path))).not.toContain('good-state')
    }
  })
})

describe('awaitAuthorizationCode', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function get(port: number, path: string): Promise<number> {
    return new Promise((resolve, reject) => {
      request({ host: '127.0.0.1', port, path }, (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })
        .on('error', reject)
        .end()
    })
  }

  it('listens on loopback only, resolves the code and closes the listener', async () => {
    const pending = awaitAuthorizationCode({
      redirectUri: 'http://127.0.0.1:0/callback',
      state: 'st',
      timeoutMs: 60_000,
    })
    const { port, code } = pending

    expect(await get(await port, '/callback?code=the-code&state=st')).toBe(200)
    expect(await code).toEqual({ success: true, value: 'the-code' })
    await expect(get(await port, '/callback?code=x&state=st')).rejects.toThrow()
  })

  it('times out, closing the listener', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const pending = awaitAuthorizationCode({
      redirectUri: 'http://127.0.0.1:0/callback',
      state: 'st',
      timeoutMs: 1_000,
    })
    const port = await pending.port

    await vi.advanceTimersByTimeAsync(1_000)

    expect(await pending.code).toMatchObject({ success: false, error: 'timeout' })
    await expect(get(port, '/callback?code=x&state=st')).rejects.toThrow()
  })
})

describe('parseLoopbackRedirect — what is bound', () => {
  it.each([
    ['http://127.0.0.1:8765/callback', { host: '127.0.0.1', port: 8765, path: '/callback' }],
    ['http://localhost:8765/cb', { host: '127.0.0.1', port: 8765, path: '/cb' }],
    ['http://[::1]:9000/x', { host: '::1', port: 9000, path: '/x' }],
  ])('binds %s to the literal loopback address', (uri, expected) => {
    expect(parseLoopbackRedirect(uri)).toEqual({ success: true, value: expected })
  })

  it('explains an unparseable redirect URI', () => {
    expect(parseLoopbackRedirect('not a url')).toEqual({ success: false, error: 'redirect_uri is not a URL' })
  })

  it('explains a non-loopback redirect URI', () => {
    expect(parseLoopbackRedirect('http://example.com:8765/callback')).toEqual({
      success: false,
      error: 'redirect_uri must be http://127.0.0.1:<port>/<path> (loopback, explicit port)',
    })
  })
})

describe('awaitAuthorizationCode — responses and cleanup', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  async function call(port: number, path: string) {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { connection: 'close' } })
    return { status: res.status, type: res.headers.get('content-type'), body: await res.text() }
  }

  it('refuses an invalid redirect URI without listening', async () => {
    const pending = awaitAuthorizationCode({ redirectUri: 'https://127.0.0.1:1/cb', state: 'st', timeoutMs: 1_000 })

    expect(await pending.port).toBe(0)
    expect(await pending.code).toEqual({
      success: false,
      error: 'redirect_uri must be http://127.0.0.1:<port>/<path> (loopback, explicit port)',
    })
  })

  it('answers a rejected callback with a plain-text error code and keeps waiting for the valid one', async () => {
    const pending = awaitAuthorizationCode({
      redirectUri: 'http://127.0.0.1:0/callback',
      state: 'st',
      timeoutMs: 60_000,
    })
    const port = await pending.port

    expect(await call(port, '/callback?code=SECRETCODE&state=evil')).toEqual({
      status: 400,
      type: 'text/plain; charset=utf-8',
      body: 'Recusado: invalid_state',
    })
    expect(await call(port, '/callback?code=SECRETCODE&state=st')).toEqual({
      status: 200,
      type: 'text/plain; charset=utf-8',
      body: 'Autorizado. Pode fechar esta aba.',
    })
    expect(await pending.code).toEqual({ success: true, value: 'SECRETCODE' })
  })

  it('answers another path with 404 and no echo of the request', async () => {
    const pending = awaitAuthorizationCode({
      redirectUri: 'http://127.0.0.1:0/callback',
      state: 'st',
      timeoutMs: 60_000,
    })
    const port = await pending.port

    expect(await call(port, '/other?code=SECRETCODE&state=st')).toMatchObject({
      status: 404,
      body: 'Recusado: not_found',
    })
    await call(port, '/callback?code=c&state=st')
    expect(await pending.code).toEqual({ success: true, value: 'c' })
  })

  it('cancels the timeout once the code arrives', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const pending = awaitAuthorizationCode({
      redirectUri: 'http://127.0.0.1:0/callback',
      state: 'st',
      timeoutMs: 60_000,
    })

    await call(await pending.port, '/callback?code=c&state=st')

    expect(await pending.code).toEqual({ success: true, value: 'c' })
    expect(vi.getTimerCount()).toBe(0)
  })
})
