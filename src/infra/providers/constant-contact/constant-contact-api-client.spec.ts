import { describe, expect, it, vi } from 'vitest'
import { AxiosError, type AxiosInstance } from 'axios'
import { ok, err, isOk, isErr, Result } from '@common/utils/result'
import { ConstantContactError } from './errors/constant-contact-error'
import { ConstantContactApiClient, ApiAdmission, CTCT_API_BASE } from './constant-contact-api-client'

const LIST = '0b5f8a52-1d0e-4c55-9a3e-2f6b7d1c9e40'
const NOW = Date.parse('2026-12-21T12:00:00Z')
const signup = { email: 'maria@example.com', firstName: 'Maria', lastName: 'Souza', listId: LIST }

type Reply = { status: number; data?: unknown; headers?: Record<string, string> }

function harness(replies: Reply[], admission?: Partial<ApiAdmission>) {
  const queue = [...replies]
  const respond = vi.fn(async () => {
    const reply = queue.shift() ?? { status: 500 }
    return { status: reply.status, data: reply.data, headers: reply.headers ?? {} }
  })
  const http = { post: respond, get: respond } as unknown as AxiosInstance
  const gate: ApiAdmission = {
    admit: vi.fn(async (): Promise<Result<void, ConstantContactError>> => ok(undefined)),
    ...admission,
  }
  return { client: new ConstantContactApiClient(http, gate, () => NOW), respond, gate }
}

const reason = (result: Result<unknown, ConstantContactError>) => (isErr(result) ? result.error.reason : 'ok')

describe('ConstantContactApiClient.signUp', () => {
  it('posts only the allowlisted properties to sign_up_form with the bearer token', async () => {
    const { client, respond } = harness([{ status: 201, data: { contact_id: 'c1', action: 'created' } }])

    await client.signUp('access-token', signup)

    expect(respond).toHaveBeenCalledWith(
      'https://api.cc.email/v3/contacts/sign_up_form',
      { email_address: 'maria@example.com', first_name: 'Maria', last_name: 'Souza', list_memberships: [LIST] },
      {
        headers: {
          Authorization: 'Bearer access-token',
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
      },
    )
    expect(CTCT_API_BASE).toBe('https://api.cc.email')
  })

  it('omits names that were not supplied', async () => {
    const { client, respond } = harness([{ status: 200, data: { action: 'updated' } }])

    await client.signUp('t', { email: 'maria@example.com', listId: LIST })

    expect((respond.mock.calls[0] as unknown[])[1]).toEqual({
      email_address: 'maria@example.com',
      list_memberships: [LIST],
    })
  })

  it.each([
    [201, 'created', 'created'],
    [200, 'updated', 'updated'],
  ])('records HTTP %i as %s', async (status, action, outcome) => {
    const { client } = harness([{ status, data: { action } }])

    const result = await client.signUp('t', signup)

    expect(isOk(result) && result.value).toEqual({ outcome, actionConflict: false })
  })

  it('flags (but accepts) a response whose action contradicts its status', async () => {
    const { client } = harness([{ status: 201, data: { action: 'updated' } }])

    const result = await client.signUp('t', signup)

    expect(isOk(result) && result.value).toEqual({ outcome: 'created', actionConflict: true })
  })

  it.each([
    [400, 'validation_rejected'],
    [422, 'validation_rejected'],
    [401, 'access_token_rejected'],
    [403, 'target_forbidden'],
    [404, 'target_not_found'],
    [500, 'provider_unavailable'],
    [503, 'provider_unavailable'],
    [301, 'unexpected_response'],
    [418, 'unexpected_response'],
  ])('classifies HTTP %i as %s', async (status, expected) => {
    const { client } = harness([
      { status, data: [{ error_key: 'some.key', error_message: 'maria@example.com is bad' }] },
    ])

    const result = await client.signUp('t', signup)

    expect(reason(result)).toBe(expected)
    expect(isErr(result) && result.error.httpStatus).toBe(status)
    expect(JSON.stringify(isErr(result) && result.error)).not.toContain('maria@example.com')
  })

  it('keeps only safe error keys from a validation failure', async () => {
    const { client } = harness([
      {
        status: 400,
        data: [{ error_key: 'contacts.api.validation.error', error_message: 'free text <b>' }, { error_key: 'x y' }],
      },
    ])

    const result = await client.signUp('t', signup)

    expect(isErr(result) && result.error.errorKeys).toEqual(['contacts.api.validation.error'])
  })

  it('treats 429 "throttled" as retryable and honours Retry-After', async () => {
    const { client } = harness([{ status: 429, data: [{ error_key: 'throttled' }], headers: { 'retry-after': '3' } }])

    const result = await client.signUp('t', signup)

    expect(isErr(result) && result.error).toMatchObject({ reason: 'throttled', retryAfterMs: 3_000 })
  })

  it('treats 429 "quota_exceeded" as a pause until the next 00:00 UTC', async () => {
    const { client } = harness([{ status: 429, data: [{ error_key: 'quota_exceeded' }] }])

    const result = await client.signUp('t', signup)

    expect(isErr(result) && result.error).toMatchObject({ reason: 'quota_exceeded', retryAfterMs: 12 * 3_600_000 })
  })

  it('treats any other 429 as throttled', async () => {
    const { client } = harness([{ status: 429, data: {} }])

    expect(reason(await client.signUp('t', signup))).toBe('throttled')
  })

  it('makes no request when admission is refused', async () => {
    const { client, respond } = harness([], { admit: vi.fn(async () => err(new ConstantContactError('throttled'))) })

    expect(reason(await client.signUp('t', signup))).toBe('throttled')
    expect(respond).not.toHaveBeenCalled()
  })

  it('maps a timeout to a retryable failure', async () => {
    const { client, respond } = harness([])
    respond.mockRejectedValueOnce(new AxiosError('timeout of 8000ms exceeded', 'ECONNABORTED'))

    expect(reason(await client.signUp('t', signup))).toBe('timeout')
  })
})

describe('ConstantContactApiClient — read-only checks', () => {
  it('reads a list by id', async () => {
    const { client, respond } = harness([{ status: 200, data: { list_id: LIST, name: 'ApologetIA' } }])

    const result = await client.getList('t', LIST)

    expect(isOk(result) && result.value).toEqual({ listId: LIST, name: 'ApologetIA' })
    expect((respond.mock.calls[0] as unknown[])[0]).toBe(`https://api.cc.email/v3/contact_lists/${LIST}`)
  })

  it('reports a list from another account (404) as target_not_found', async () => {
    const { client } = harness([{ status: 404 }])

    expect(reason(await client.getList('t', LIST))).toBe('target_not_found')
  })

  it('follows pagination of the active lists and finds the id on a later page', async () => {
    const { client, respond } = harness([
      {
        status: 200,
        data: { lists: [{ list_id: 'other' }], _links: { next: { href: '/v3/contact_lists?cursor=abc' } } },
      },
      { status: 200, data: { lists: [{ list_id: LIST }] } },
    ])

    const result = await client.isListActive('t', LIST)

    expect(isOk(result) && result.value).toBe(true)
    expect((respond.mock.calls[0] as unknown[])[0]).toBe(
      'https://api.cc.email/v3/contact_lists?status=active&limit=500',
    )
    expect((respond.mock.calls[1] as unknown[])[0]).toBe('https://api.cc.email/v3/contact_lists?cursor=abc')
  })

  it('answers false when the id is on no page of active lists', async () => {
    const { client } = harness([{ status: 200, data: { lists: [{ list_id: 'other' }] } }])

    expect(await client.isListActive('t', LIST)).toEqual(ok(false))
  })

  it('never follows a pagination link to another host', async () => {
    const { client, respond } = harness([
      {
        status: 200,
        data: { lists: [], _links: { next: { href: 'https://evil.example/v3/contact_lists?cursor=x' } } },
      },
    ])

    expect(reason(await client.isListActive('t', LIST))).toBe('unexpected_response')
    expect(respond).toHaveBeenCalledTimes(1)
  })

  it('reconciles: reports membership and permission for an existing contact', async () => {
    const { client, respond } = harness([
      {
        status: 200,
        data: {
          contacts: [
            {
              email_address: { address: 'maria@example.com', permission_to_send: 'unsubscribed' },
              list_memberships: [LIST],
            },
          ],
        },
      },
    ])

    const result = await client.findContact('t', 'maria@example.com', LIST)

    expect(isOk(result) && result.value).toEqual({
      found: true,
      onList: true,
      permission: 'unsubscribed',
      optedOutAt: null,
    })
    const url = new URL((respond.mock.calls[0] as unknown[])[0] as string)
    expect(url.pathname).toBe('/v3/contacts')
    expect(url.searchParams.get('email')).toBe('maria@example.com')
    expect(url.searchParams.get('include')).toBe('list_memberships')
    expect(url.searchParams.get('status')).toBe('all')
  })

  it('reconciles: reports an absent contact', async () => {
    const { client } = harness([{ status: 200, data: { contacts: [] } }])

    expect(await client.findContact('t', 'maria@example.com', LIST)).toEqual(ok({ found: false }))
  })
})

const callable = (props: Record<string, unknown>) => Object.assign(() => undefined, props)
const pageLinkingTo = (cursor: number): Reply => ({
  status: 200,
  data: { lists: [{ list_id: 'other' }], _links: { next: { href: `/v3/contact_lists?cursor=${cursor}` } } },
})

describe('ConstantContactApiClient.signUp — body and response edges', () => {
  it('omits blank names instead of sending them', async () => {
    const { client, respond } = harness([{ status: 200, data: { action: 'updated' } }])

    await client.signUp('t', { email: 'maria@example.com', firstName: '', lastName: '', listId: LIST })

    expect((respond.mock.calls[0] as unknown[])[1]).toStrictEqual({
      email_address: 'maria@example.com',
      list_memberships: [LIST],
    })
  })

  it('sends no name keys at all when names are absent', async () => {
    const { client, respond } = harness([{ status: 200, data: { action: 'updated' } }])

    await client.signUp('t', { email: 'maria@example.com', listId: LIST })

    expect(Object.keys((respond.mock.calls[0] as unknown[])[1] as object)).toEqual([
      'email_address',
      'list_memberships',
    ])
  })

  it.each([
    ['no action field', { contact_id: 'c1' }],
    ['a null body', null],
    ['an empty body', ''],
    ['a callable body', callable({ action: 'updated' })],
  ])('does not flag a conflict for %s', async (_label, data) => {
    const { client } = harness([{ status: 201, data }])

    const result = await client.signUp('t', signup)

    expect(isOk(result) && result.value).toEqual({ outcome: 'created', actionConflict: false })
  })

  it.each([202, 204, 299])('does not accept HTTP %i as a sign-up outcome', async (status) => {
    const { client } = harness([{ status, data: { action: 'created' } }])

    expect(reason(await client.signUp('t', signup))).toBe('unexpected_response')
  })
})

describe('ConstantContactApiClient.getList — response shape', () => {
  it.each([
    ['no name', { list_id: LIST }],
    ['no list_id', { name: 'ApologetIA' }],
    ['a numeric list_id', { list_id: 7, name: 'ApologetIA' }],
    ['a numeric name', { list_id: LIST, name: 7 }],
  ])('treats a list with %s as an unexpected response', async (_label, data) => {
    const { client } = harness([{ status: 200, data }])

    expect(reason(await client.getList('t', LIST))).toBe('unexpected_response')
  })

  it('encodes the list id into the path', async () => {
    const { client, respond } = harness([{ status: 200, data: { list_id: 'a/b', name: 'x' } }])

    await client.getList('t', 'a/b?c')

    expect((respond.mock.calls[0] as unknown[])[0]).toBe('https://api.cc.email/v3/contact_lists/a%2Fb%3Fc')
  })

  it('makes no request when admission is refused, and returns the refusal', async () => {
    const { client, respond } = harness([], {
      admit: vi.fn(async () => err(new ConstantContactError('quota_exceeded'))),
    })

    expect(reason(await client.getList('t', LIST))).toBe('quota_exceeded')
    expect(respond).not.toHaveBeenCalled()
  })

  it('maps a transport failure on a read', async () => {
    const { client, respond } = harness([])
    respond.mockRejectedValueOnce(new AxiosError('reset', 'ECONNRESET'))

    expect(reason(await client.getList('t', LIST))).toBe('network_error')
  })

  it('does not accept a 201 on a read', async () => {
    const { client } = harness([{ status: 201, data: { list_id: LIST, name: 'ApologetIA' } }])

    expect(reason(await client.getList('t', LIST))).toBe('unexpected_response')
  })
})

describe('ConstantContactApiClient.isListActive — pagination limits and links', () => {
  it('follows at most 20 pages, then reports the chain as unexpected', async () => {
    const { client, respond } = harness(Array.from({ length: 30 }, (_, i) => pageLinkingTo(i)))

    expect(reason(await client.isListActive('t', LIST))).toBe('unexpected_response')
    expect(respond).toHaveBeenCalledTimes(20)
  })

  it('still reads the 20th page', async () => {
    const pages = Array.from({ length: 19 }, (_, i) => pageLinkingTo(i))
    const { client } = harness([...pages, { status: 200, data: { lists: [{ list_id: LIST }] } }])

    expect(await client.isListActive('t', LIST)).toEqual(ok(true))
  })

  it.each([
    ['a null href', { next: { href: null } }],
    ['an empty href', { next: { href: '' } }],
    ['no next link', {}],
  ])('stops at a page with %s', async (_label, links) => {
    const { client, respond } = harness([{ status: 200, data: { lists: [], _links: links } }])

    expect(await client.isListActive('t', LIST)).toEqual(ok(false))
    expect(respond).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a numeric href', 42],
    ['a path outside /v3/', '/v2/contact_lists?cursor=x'],
    ['a protocol-relative href', '//evil.example/v3/contact_lists'],
  ])('refuses %s', async (_label, href) => {
    const { client } = harness([{ status: 200, data: { lists: [], _links: { next: { href } } } }])

    expect(reason(await client.isListActive('t', LIST))).toBe('unexpected_response')
  })

  it.each([
    ['a null body', null],
    ['a non-array lists field', { lists: 'nope' }],
    ['a callable list entry', { lists: [callable({ list_id: LIST })] }],
    ['a null list entry', { lists: [null] }],
  ])('answers false for %s', async (_label, data) => {
    const { client } = harness([{ status: 200, data }])

    expect(await client.isListActive('t', LIST)).toEqual(ok(false))
  })

  it('propagates a failed page', async () => {
    const { client } = harness([pageLinkingTo(1), { status: 503 }])

    expect(reason(await client.isListActive('t', LIST))).toBe('provider_unavailable')
  })
})

describe('ConstantContactApiClient.findContact — response shape', () => {
  it('returns the failure instead of reading an error as "not found"', async () => {
    const { client } = harness([{ status: 503 }])

    expect(reason(await client.findContact('t', 'maria@example.com', LIST))).toBe('provider_unavailable')
  })

  it.each([
    ['no email_address', { list_memberships: [LIST] }],
    ['a non-string permission', { email_address: { permission_to_send: 5 }, list_memberships: [LIST] }],
  ])('reports permission as null for a contact with %s', async (_label, contact) => {
    const { client } = harness([{ status: 200, data: { contacts: [contact] } }])

    const result = await client.findContact('t', 'maria@example.com', LIST)

    expect(isOk(result) && result.value).toStrictEqual({
      found: true,
      onList: true,
      permission: null,
      optedOutAt: null,
    })
  })

  it.each([
    ['the format the real API returns', '2026-12-26T18:39:47Z', new Date('2026-12-26T18:39:47Z')],
    ['an offset', '2026-12-26T15:39:47-03:00', new Date('2026-12-26T18:39:47Z')],
    ['garbage', 'yesterday', null],
    ['a number', 1_797_000_000_000, null],
    ['nothing', undefined, null],
  ])('reads when the person unsubscribed: %s', async (_label, opt_out_date, expected) => {
    const email_address = { permission_to_send: 'unsubscribed', opt_out_date }
    const { client } = harness([{ status: 200, data: { contacts: [{ email_address, list_memberships: [LIST] }] } }])

    const result = await client.findContact('t', 'maria@example.com', LIST)

    expect(isOk(result) && result.value).toMatchObject({ permission: 'unsubscribed', optedOutAt: expected })
  })

  it('reports a contact that is not on the list', async () => {
    const { client } = harness([
      {
        status: 200,
        data: { contacts: [{ email_address: { permission_to_send: 'implicit' }, list_memberships: 'x' }] },
      },
    ])

    const result = await client.findContact('t', 'maria@example.com', LIST)

    expect(isOk(result) && result.value).toEqual({
      found: true,
      onList: false,
      permission: 'implicit',
      optedOutAt: null,
    })
  })

  it('encodes the address in the query string', async () => {
    const { client, respond } = harness([{ status: 200, data: { contacts: [] } }])

    await client.findContact('t', 'maria+tag@example.com', LIST)

    expect((respond.mock.calls[0] as unknown[])[0]).toBe(
      'https://api.cc.email/v3/contacts?email=maria%2Btag%40example.com&status=all&include=list_memberships',
    )
  })
})
