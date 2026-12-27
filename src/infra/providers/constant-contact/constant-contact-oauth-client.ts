import type { AxiosInstance } from 'axios'
import { ok, err, Result } from '@common/utils/result'
import { ConstantContactError, ConstantContactReason } from './errors/constant-contact-error'
import { headerValue, parseRetryAfter, transportFailure } from './constant-contact-http'

export const CTCT_TOKEN_URL = 'https://authz.constantcontact.com/oauth2/default/v1/token'

export interface ConstantContactClientCredentials {
  clientId: string
  clientSecret: string
}

export interface ConstantContactTokenGrant {
  accessToken: string
  /** From `expires_in`; never assumed. */
  expiresInMs: number
  /** Present only when the provider rotated (or re-issued) it. */
  refreshToken?: string
}

/**
 * The OAuth token endpoint, and nothing else. One request per call: retries,
 * caching and coordination belong to the token manager. Credentials go in the
 * Basic header and the form body — never in the URL — and the body is built
 * with URLSearchParams so a refresh token with `&` or `+` survives intact.
 */
export class ConstantContactOAuthClient {
  constructor(
    private readonly http: AxiosInstance,
    private readonly credentials: ConstantContactClientCredentials,
    private readonly now: () => number = Date.now,
    private readonly tokenUrl: string = CTCT_TOKEN_URL,
  ) {}

  async refresh(refreshToken: string): Promise<Result<ConstantContactTokenGrant, ConstantContactError>> {
    return this.request(new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }))
  }

  /** Used once, by the bootstrap script, to turn an authorization code into tokens. */
  async exchangeCode(
    code: string,
    redirectUri: string,
  ): Promise<Result<ConstantContactTokenGrant, ConstantContactError>> {
    return this.request(new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri }))
  }

  private async request(form: URLSearchParams): Promise<Result<ConstantContactTokenGrant, ConstantContactError>> {
    const basic = Buffer.from(`${this.credentials.clientId}:${this.credentials.clientSecret}`).toString('base64')

    let response: { status: number; data: unknown; headers: unknown }
    try {
      response = await this.http.post(this.tokenUrl, form.toString(), {
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
      })
    } catch (error) {
      return err(transportFailure(error))
    }

    return response.status >= 200 && response.status < 300
      ? parseGrant(response.data)
      : err(
          classifyTokenFailure(
            response.status,
            response.data,
            headerValue(response.headers, 'retry-after'),
            this.now(),
          ),
        )
  }
}

function parseGrant(data: unknown): Result<ConstantContactTokenGrant, ConstantContactError> {
  const body = data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  const accessToken = nonBlankString(body.access_token)
  const expiresInSec = positiveSeconds(body.expires_in)

  if (!accessToken || expiresInSec === undefined) {
    return err(new ConstantContactError('invalid_token_response'))
  }

  const refreshToken = nonBlankString(body.refresh_token)
  return ok({ accessToken, expiresInMs: expiresInSec * 1000, ...(refreshToken && { refreshToken }) })
}

function nonBlankString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** `expires_in` as a positive number of seconds, given as a number or a numeric string. */
function positiveSeconds(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined
  const seconds = Number(value)
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined
}

function classifyTokenFailure(status: number, data: unknown, retryAfter: unknown, nowMs: number): ConstantContactError {
  if (status === 429) {
    return new ConstantContactError('throttled', {
      httpStatus: status,
      retryAfterMs: parseRetryAfter(retryAfter, nowMs),
    })
  }
  if (status >= 500) return new ConstantContactError('provider_unavailable', { httpStatus: status })

  const oauthError = data && typeof data === 'object' ? (data as { error?: unknown }).error : undefined
  return new ConstantContactError(tokenRejectionReason(status, oauthError), { httpStatus: status })
}

function tokenRejectionReason(status: number, oauthError: unknown): ConstantContactReason {
  if (status === 401 || oauthError === 'invalid_client') return 'invalid_client'
  if (oauthError === 'invalid_grant') return 'invalid_grant'
  return status >= 400 ? 'token_request_rejected' : 'unexpected_response'
}
