import { describe, expect, it, vi } from 'vitest'
import { ok, err, isErr, isOk, Result } from '@common/utils/result'
import { ConstantContactError } from './errors/constant-contact-error'
import { ConstantContactListPreflight, CTCT_EXPECTED_LIST_NAME } from './constant-contact-list-preflight'

const LIST = '0b5f8a52-1d0e-4c55-9a3e-2f6b7d1c9e40'

function harness(
  list: Result<{ listId: string; name: string }, ConstantContactError>,
  active: Result<boolean, ConstantContactError> = ok(true),
) {
  let now = 0
  const api = { getList: vi.fn(async () => list), isListActive: vi.fn(async () => active) }
  const preflight = new ConstantContactListPreflight(api, LIST, () => now)
  return { preflight, api, advance: (ms: number) => (now += ms) }
}

const reason = (result: Result<void, ConstantContactError>) => (isErr(result) ? result.error.reason : 'verified')

describe('ConstantContactListPreflight', () => {
  it('expects the list named exactly "ApologetIA"', () => {
    expect(CTCT_EXPECTED_LIST_NAME).toBe('ApologetIA')
  })

  it('verifies the configured list by id, exact name and active status', async () => {
    const { preflight, api } = harness(ok({ listId: LIST, name: 'ApologetIA' }))

    expect(reason(await preflight.verify('t'))).toBe('verified')
    expect(api.getList).toHaveBeenCalledWith('t', LIST)
    expect(api.isListActive).toHaveBeenCalledWith('t', LIST)
  })

  it('caches a success for ten minutes, then checks again', async () => {
    const { preflight, api, advance } = harness(ok({ listId: LIST, name: 'ApologetIA' }))
    await preflight.verify('t')
    advance(10 * 60_000 - 1)
    await preflight.verify('t')
    expect(api.getList).toHaveBeenCalledTimes(1)

    advance(2)
    await preflight.verify('t')
    expect(api.getList).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['a different name', { listId: LIST, name: 'My Contacts' }],
    ['a name differing only in case', { listId: LIST, name: 'apologetia' }],
    ['a different id', { listId: '7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f', name: 'ApologetIA' }],
  ])('blocks writes on %s', async (_label, list) => {
    const { preflight } = harness(ok(list))

    expect(reason(await preflight.verify('t'))).toBe('target_mismatch')
  })

  it('blocks writes when the list is not in the active collection', async () => {
    const { preflight } = harness(ok({ listId: LIST, name: 'ApologetIA' }), ok(false))

    expect(reason(await preflight.verify('t'))).toBe('target_mismatch')
  })

  it('passes a provider failure through and never caches it', async () => {
    const { preflight, api } = harness(err(new ConstantContactError('target_not_found', { httpStatus: 404 })))

    expect(reason(await preflight.verify('t'))).toBe('target_not_found')
    await preflight.verify('t')
    expect(api.getList).toHaveBeenCalledTimes(2)
  })

  it('does not cache a mismatch either', async () => {
    const { preflight, api } = harness(ok({ listId: LIST, name: 'Other' }))
    await preflight.verify('t')
    await preflight.verify('t')
    expect(isOk(await preflight.verify('t'))).toBe(false)
    expect(api.getList).toHaveBeenCalledTimes(3)
  })
})
