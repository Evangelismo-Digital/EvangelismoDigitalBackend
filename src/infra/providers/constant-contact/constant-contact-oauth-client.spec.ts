import { describe, expect, it, vi } from 'vitest'
import { AxiosError, AxiosHeaders, type AxiosInstance } from 'axios'
import { isErr, isOk } from '@common/utils/result'
import { ConstantContactOAuthClient, CTCT_TOKEN_URL } from './constant-contact-oauth-client'

const credentials = { clientId: 'api-key', clientSecret: 's3cr3t' }

function httpReturning(status: number, data: unknown, headers: Record<string, string> = {}) {
  const post = vi.fn().mockResolvedValue({ status, data, headers })
  return { http: { post } as unknown as AxiosInstance, post }
}

function httpThrowing(code: string) {
  const error = new AxiosError('boom', code, { headers: new AxiosHeaders({ Authorization: 'Basic leak' }) })
  const post = vi.fn().mockRejectedValue(error)
  return { http: { post } as unknown as AxiosInstance, post }
}

const NOW = Date.parse('2026-12-21T12:00:00Z')

describe('ConstantContactOAuthClient.refresh', () => {
  it('posts a form-encoded refresh grant with Basic credentials and nothing secret in the URL', async () => {
    const { http, post } = httpReturning(200, { access_token: 'at', expires_in: 3600, token_type: 'Bearer' })
    const client = new ConstantContactOAuthClient(http, credentials, () => NOW)

    await client.refresh('rt with spaces&=+/')

    const [url, body, config] = post.mock.calls[0] as [string, string, { headers: Record<string, string> }]
    expect(url).toBe('https://authz.constantcontact.com/oauth2/default/v1/token')
    expect(url).toBe(CTCT_TOKEN_URL)
    expect(body).toBe('grant_type=refresh_token&refresh_token=rt+with+spaces%26%3D%2B%2F')
    expect(config.headers).toEqual({
      Authorization: `Basic ${Buffer.from('api-key:s3cr3t').toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    })
    expect(url).not.toContain('rt')
  })

  it.each([
    ['a number', 3600],
    ['a numeric string', '3600'],
  ])('accepts expires_in as %s', async (_label, expiresIn) => {
    const { http } = httpReturning(200, { access_token: 'at', expires_in: expiresIn, refresh_token: 'rt2' })

    const result = await new ConstantContactOAuthClient(http, credentials, () => NOW).refresh('rt')

    expect(isOk(result) && result.value).toEqual({ accessToken: 'at', expiresInMs: 3_600_000, refreshToken: 'rt2' })
  })

  it('omits the refresh token when the response does not carry one', async () => {
    const { http } = httpReturning(200, { access_token: 'at', expires_in: 60 })

    const result = await new ConstantContactOAuthClient(http, credentials, () => NOW).refresh('rt')

    expect(isOk(result) && result.value).toEqual({ accessToken: 'at', expiresInMs: 60_000 })
  })

  it.each([
    ['no access token', { expires_in: 3600 }],
    ['a blank access token', { access_token: ' ', expires_in: 3600 }],
    ['zero expires_in', { access_token: 'at', expires_in: 0 }],
    ['negative expires_in', { access_token: 'at', expires_in: -5 }],
    ['non-numeric expires_in', { access_token: 'at', expires_in: 'soon' }],
    ['a non-object body', 'ok'],
  ])('rejects a token response with %s', async (_label, data) => {
    const { http } = httpReturning(200, data)

    const result = await new ConstantContactOAuthClient(http, credentials, () => NOW).refresh('rt')

    expect(isErr(result) && result.error.reason).toBe('invalid_token_response')
  })

  it.each([
    [400, { error: 'invalid_grant' }, 'invalid_grant'],
    [401, { error: 'invalid_client' }, 'invalid_client'],
    [400, { error: 'unsupported_grant_type' }, 'token_request_rejected'],
    [403, {}, 'token_request_rejected'],
    [429, {}, 'throttled'],
    [503, {}, 'provider_unavailable'],
    [302, {}, 'unexpected_response'],
  ])('classifies HTTP %i %j as %s', async (status, data, reason) => {
    const { http } = httpReturning(status, data)

    const result = await new ConstantContactOAuthClient(http, credentials, () => NOW).refresh('rt')

    expect(isErr(result) && result.error).toMatchObject({ reason, httpStatus: status })
  })

  it('honours a Retry-After in seconds on 429', async () => {
    const { http } = httpReturning(429, {}, { 'retry-after': '7' })

    const result = await new ConstantContactOAuthClient(http, credentials, () => NOW).refresh('rt')

    expect(isErr(result) && result.error.retryAfterMs).toBe(7_000)
  })

  it.each([
    ['ECONNABORTED', 'timeout'],
    ['ETIMEDOUT', 'timeout'],
    ['ECONNRESET', 'network_error'],
    ['ENOTFOUND', 'network_error'],
  ])('maps transport error %s to %s without keeping the axios error', async (code, reason) => {
    const { http } = httpThrowing(code)

    const result = await new ConstantContactOAuthClient(http, credentials, () => NOW).refresh('rt')

    expect(isErr(result) && result.error.reason).toBe(reason)
    expect(isErr(result) && JSON.stringify({ ...result.error, cause: String(result.error.cause) })).not.toContain(
      'leak',
    )
  })

  it.each([200, 201, 299])('treats HTTP %i as a successful grant', async (status) => {
    const { http } = httpReturning(status, { access_token: 'at', expires_in: 60 })

    const result = await new ConstantContactOAuthClient(http, credentials, () => NOW).refresh('rt')

    expect(isOk(result) && result.value).toEqual({ accessToken: 'at', expiresInMs: 60_000 })
  })

  it.each([199, 300, 304])('does not read a grant out of HTTP %i, even with a token in the body', async (status) => {
    const { http } = httpReturning(status, { access_token: 'at', expires_in: 60 })

    const result = await new ConstantContactOAuthClient(http, credentials, () => NOW).refresh('rt')

    expect(isErr(result) && result.error).toMatchObject({ reason: 'unexpected_response', httpStatus: status })
  })

  it('trims the tokens it returns', async () => {
    const { http } = httpReturning(200, { access_token: ' at \n', expires_in: 60, refresh_token: '\trt2 ' })

    const result = await new ConstantContactOAuthClient(http, credentials, () => NOW).refresh('rt')

    expect(isOk(result) && result.value).toEqual({ accessToken: 'at', expiresInMs: 60_000, refreshToken: 'rt2' })
  })

  it.each([
    ['a boolean expires_in', { access_token: 'at', expires_in: true }],
    ['an array expires_in', { access_token: 'at', expires_in: [3600] }],
    ['an infinite expires_in', { access_token: 'at', expires_in: 'Infinity' }],
    ['a null body', null],
    ['a callable body', Object.assign(() => undefined, { access_token: 'at', expires_in: 60 })],
  ])('rejects a token response with %s', async (_label, data) => {
    const { http } = httpReturning(200, data)

    const result = await new ConstantContactOAuthClient(http, credentials, () => NOW).refresh('rt')

    expect(isErr(result) && result.error.reason).toBe('invalid_token_response')
  })

  it.each([
    [500, {}, 'provider_unavailable'],
    [401, {}, 'invalid_client'],
    [401, { error: 'invalid_grant' }, 'invalid_client'],
    [400, { error: 'invalid_client' }, 'invalid_client'],
    [400, null, 'token_request_rejected'],
    [400, 'invalid_grant', 'token_request_rejected'],
    [400, Object.assign(() => undefined, { error: 'invalid_grant' }), 'token_request_rejected'],
  ])('classifies HTTP %i with body %j as %s', async (status, data, reason) => {
    const { http } = httpReturning(status, data)

    const result = await new ConstantContactOAuthClient(http, credentials, () => NOW).refresh('rt')

    expect(isErr(result) && result.error).toMatchObject({ reason, httpStatus: status })
  })
})

describe('ConstantContactOAuthClient.exchangeCode', () => {
  it('posts an authorization_code grant with the redirect URI, form-encoded, to the token endpoint', async () => {
    const { http, post } = httpReturning(200, { access_token: 'at', expires_in: 3600, refresh_token: 'rt' })
    const client = new ConstantContactOAuthClient(http, credentials, () => NOW)

    const result = await client.exchangeCode('code/with+chars', 'http://localhost:5555/callback')

    const [url, body, config] = post.mock.calls[0] as [string, string, { headers: Record<string, string> }]
    expect(url).toBe('https://authz.constantcontact.com/oauth2/default/v1/token')
    expect(body).toBe(
      'grant_type=authorization_code&code=code%2Fwith%2Bchars&redirect_uri=http%3A%2F%2Flocalhost%3A5555%2Fcallback',
    )
    expect(config.headers.Authorization).toBe(`Basic ${Buffer.from('api-key:s3cr3t').toString('base64')}`)
    expect(isOk(result) && result.value).toEqual({ accessToken: 'at', expiresInMs: 3_600_000, refreshToken: 'rt' })
  })

  it('posts to an injected token URL', async () => {
    const { http, post } = httpReturning(200, { access_token: 'at', expires_in: 60 })

    await new ConstantContactOAuthClient(http, credentials, () => NOW, 'http://stub/token').exchangeCode('c', 'r')

    expect(post.mock.calls[0]?.[0]).toBe('http://stub/token')
  })
})
