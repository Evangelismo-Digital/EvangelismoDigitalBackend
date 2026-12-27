import type { AxiosInstance } from 'axios'
import { ok, err, isErr, Result } from '@common/utils/result'
import { ConstantContactError } from './errors/constant-contact-error'
import { headerValue, parseRetryAfter, safeErrorKeys, transportFailure } from './constant-contact-http'

export const CTCT_API_BASE = 'https://api.cc.email'
/** Enough for any account this integration targets; a longer chain is treated as a malformed response. */
const MAX_LIST_PAGES = 20

/** Every request passes this first: per-second and daily limits, shared by all workers. */
export interface ApiAdmission {
  admit(): Promise<Result<void, ConstantContactError>>
}

export interface SignUpRequest {
  email: string
  firstName?: string
  lastName?: string
  listId: string
}

export interface SignUpResult {
  outcome: 'created' | 'updated'
  /** The response `action` disagreed with the status; logged, never retried. */
  actionConflict: boolean
}

export type ContactLookup =
  | { found: false }
  /** `optedOutAt`: `null` when the contact never unsubscribed, or the date is missing or unreadable. */
  | { found: true; onList: boolean; permission: string | null; optedOutAt: Date | null }

interface RawResponse {
  status: number
  data: unknown
  headers: unknown
}

/**
 * The Contacts and Lists endpoints this integration may touch: one write
 * (`sign_up_form`) and three reads (list by id, active lists, contact by e-mail).
 * One HTTP request per call — no hidden retries, no redirects followed — and
 * every failure comes back as a closed-set `ConstantContactError`.
 */
export class ConstantContactApiClient {
  constructor(
    private readonly http: AxiosInstance,
    private readonly admission: ApiAdmission,
    private readonly now: () => number = Date.now,
    private readonly baseUrl: string = CTCT_API_BASE,
  ) {}

  async signUp(accessToken: string, request: SignUpRequest): Promise<Result<SignUpResult, ConstantContactError>> {
    const response = await this.send(() =>
      this.http.post(`${this.baseUrl}/v3/contacts/sign_up_form`, signUpBody(request), this.config(accessToken)),
    )
    if (isErr(response)) return response

    const { status, data } = response.value
    if (status !== 200 && status !== 201) return err(this.classify(response.value))

    return ok(readSignUp(status, data))
  }

  async getList(
    accessToken: string,
    listId: string,
  ): Promise<Result<{ listId: string; name: string }, ConstantContactError>> {
    const response = await this.get(accessToken, `/v3/contact_lists/${encodeURIComponent(listId)}`)
    if (isErr(response)) return response

    const data = response.value as { list_id?: unknown; name?: unknown }
    return typeof data.list_id === 'string' && typeof data.name === 'string'
      ? ok({ listId: data.list_id, name: data.name })
      : err(new ConstantContactError('unexpected_response'))
  }

  /** Whether the id appears in the active-lists collection, following pagination on this host only. */
  async isListActive(accessToken: string, listId: string): Promise<Result<boolean, ConstantContactError>> {
    let path: string | null = '/v3/contact_lists?status=active&limit=500'
    let pages = 0

    while (path !== null) {
      if (pages >= MAX_LIST_PAGES) return err(new ConstantContactError('unexpected_response'))
      pages += 1

      const page = await this.listPage(accessToken, path, listId)
      if (isErr(page)) return page
      if (page.value.found) return ok(true)
      path = page.value.next
    }

    return ok(false)
  }

  private async listPage(
    accessToken: string,
    path: string,
    listId: string,
  ): Promise<Result<ListsPage, ConstantContactError>> {
    const response = await this.get(accessToken, path)
    return isErr(response) ? response : readListsPage(response.value, listId)
  }

  /**
   * Who this person is to the account right now, unsubscribed and deleted contacts
   * included. An unsubscribed contact still lists its memberships, so `permission`
   * must be read before `onList`. The address travels in the query string; that URL
   * is never logged.
   */
  async findContact(
    accessToken: string,
    email: string,
    listId: string,
  ): Promise<Result<ContactLookup, ConstantContactError>> {
    const query = new URLSearchParams({ email, status: 'all', include: 'list_memberships' })
    const response = await this.get(accessToken, `/v3/contacts?${query.toString()}`)
    if (isErr(response)) return response

    return ok(readContact(response.value, listId))
  }

  private async get(accessToken: string, path: string): Promise<Result<unknown, ConstantContactError>> {
    const response = await this.send(() => this.http.get(`${this.baseUrl}${path}`, this.config(accessToken)))
    if (isErr(response)) return response

    return response.value.status === 200 ? ok(response.value.data) : err(this.classify(response.value))
  }

  private async send(request: () => Promise<RawResponse>): Promise<Result<RawResponse, ConstantContactError>> {
    const admitted = await this.admission.admit()
    if (isErr(admitted)) return admitted

    try {
      return ok(await request())
    } catch (error) {
      return err(transportFailure(error))
    }
  }

  private classify(response: RawResponse): ConstantContactError {
    const httpStatus = response.status
    const errorKeys = safeErrorKeys(response.data)

    if (httpStatus === 429) return this.classifyTooManyRequests(response, errorKeys)
    if (httpStatus >= 500) return new ConstantContactError('provider_unavailable', { httpStatus })

    return new ConstantContactError(STATUS_REASONS.get(httpStatus) ?? 'unexpected_response', { httpStatus, errorKeys })
  }

  private classifyTooManyRequests(response: RawResponse, errorKeys: string[] | undefined): ConstantContactError {
    if (errorKeys?.includes('quota_exceeded')) {
      return new ConstantContactError('quota_exceeded', {
        httpStatus: 429,
        retryAfterMs: msUntilNextUtcMidnight(this.now()),
      })
    }

    const retryAfterMs = parseRetryAfter(headerValue(response.headers, 'retry-after'), this.now())
    return new ConstantContactError('throttled', { httpStatus: 429, retryAfterMs })
  }

  private config(accessToken: string) {
    return {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
    }
  }
}

/** Only the allowlisted properties; absent names are omitted so existing contact data is kept. */
function signUpBody(request: SignUpRequest): Record<string, unknown> {
  const body: Record<string, unknown> = { email_address: request.email }
  if (request.firstName) body.first_name = request.firstName
  if (request.lastName) body.last_name = request.lastName
  body.list_memberships = [request.listId]
  return body
}

function readSignUp(status: 200 | 201, data: unknown): SignUpResult {
  const outcome = status === 201 ? 'created' : 'updated'
  const action = data && typeof data === 'object' ? (data as { action?: unknown }).action : undefined
  return { outcome, actionConflict: action !== undefined && action !== outcome }
}

const STATUS_REASONS = new Map<number, ConstantContactError['reason']>([
  [400, 'validation_rejected'],
  [422, 'validation_rejected'],
  [401, 'access_token_rejected'],
  [403, 'target_forbidden'],
  [404, 'target_not_found'],
])

interface ListsPage {
  found: boolean
  next: string | null
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function readListsPage(data: unknown, listId: string): Result<ListsPage, ConstantContactError> {
  const page = asObject(data)
  const lists: unknown[] = Array.isArray(page.lists) ? page.lists : []
  if (lists.some((list) => asObject(list).list_id === listId)) return ok({ found: true, next: null })

  const next = nextPath(asObject(asObject(page._links).next).href)
  return isErr(next) ? next : ok({ found: false, next: next.value })
}

function readContact(data: unknown, listId: string): ContactLookup {
  const contacts = asObject(data).contacts
  if (!Array.isArray(contacts) || contacts.length === 0) return { found: false }

  const contact = asObject(contacts[0])
  const memberships: unknown[] = Array.isArray(contact.list_memberships) ? contact.list_memberships : []
  const email = asObject(contact.email_address)
  return {
    found: true,
    onList: memberships.includes(listId),
    permission: typeof email.permission_to_send === 'string' ? email.permission_to_send : null,
    optedOutAt: readDate(email.opt_out_date),
  }
}

function readDate(value: unknown): Date | null {
  const date = new Date(typeof value === 'string' ? value : Number.NaN)
  return Number.isNaN(date.getTime()) ? null : date
}

/** A next-page link must stay on the API host: a relative `/v3/...` path, nothing else. */
function nextPath(href: unknown): Result<string | null, ConstantContactError> {
  if (href === undefined || href === null || href === '') return ok(null)
  return typeof href === 'string' && href.startsWith('/v3/')
    ? ok(href)
    : err(new ConstantContactError('unexpected_response'))
}

/** The daily quota resets at 00:00 UTC. */
export function msUntilNextUtcMidnight(nowMs: number): number {
  const now = new Date(nowMs)
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - nowMs
}
