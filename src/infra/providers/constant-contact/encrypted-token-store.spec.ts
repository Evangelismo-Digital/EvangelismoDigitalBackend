import { describe, expect, it } from 'vitest'
import { err, isErr, isOk, Result } from '@common/utils/result'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { InMemoryConstantContactCredentialRepository } from '@modules/marketing/repositories/in-memory-constant-contact-credential.repository'
import { ConstantContactError } from './errors/constant-contact-error'
import { EncryptedTokenStore } from './encrypted-token-store'
import { decryptSecret, encryptSecret } from './token-cipher'

const KEY = Buffer.alloc(32, 4)
const OTHER_KEY = Buffer.alloc(32, 5)
const REFRESH_AAD = 'constant-contact:default'
const ACCESS_AAD = 'constant-contact:default:access'
const tokens = {
  refreshToken: 'rt-plain',
  access: { token: 'at-plain', expiresAt: new Date('2026-12-27T12:00:00Z') },
  renewedAt: new Date('2026-12-26T12:00:00Z'),
}

function harness() {
  const repository = new InMemoryConstantContactCredentialRepository()
  return { repository, store: new EncryptedTokenStore(repository, KEY) }
}

describe('EncryptedTokenStore', () => {
  it('seals both tokens, each bound to its own purpose, and opens them again', async () => {
    const { repository, store } = harness()

    expect(await store.save(tokens, null)).toEqual({ success: true, value: 1 })

    const row = repository.rows.get('default')
    expect(JSON.stringify(row)).not.toMatch(/rt-plain|at-plain/)
    expect(row && decryptSecret(row.refresh, KEY, REFRESH_AAD)).toBe('rt-plain')
    expect(row?.access && decryptSecret(row.access.sealed, KEY, ACCESS_AAD)).toBe('at-plain')
    expect(await store.load()).toEqual({ success: true, value: { ...tokens, version: 1 } })
  })

  it('refuses an access token copied into the refresh token field', async () => {
    const { repository, store } = harness()
    repository.rows.set('default', {
      refresh: encryptSecret('at-plain', KEY, ACCESS_AAD),
      access: null,
      renewedAt: null,
      version: 1,
    })

    const loaded = await store.load()

    expect(isErr(loaded) && loaded.error.reason).toBe('token_store_unreadable')
  })

  it('answers null when nothing is stored, and when another worker saved first', async () => {
    const { store } = harness()
    expect(await store.load()).toEqual({ success: true, value: null })
    await store.save(tokens, null)

    expect(await store.save(tokens, null)).toEqual({ success: true, value: null })
  })

  it('reports a database outage as unavailable, on load, save and authorize', async () => {
    const { repository, store } = harness()
    repository.load = async () => err(new DatabaseQueryError())
    repository.save = async () => err(new DatabaseQueryError())

    const results: Result<unknown, ConstantContactError>[] = [
      await store.load(),
      await store.save(tokens, null),
      await store.authorize('rt'),
    ]
    for (const result of results) {
      expect(isErr(result) && result.error.reason).toBe('token_store_unavailable')
    }
  })

  describe('authorize (a person just approved the app)', () => {
    it('stores the first refresh token', async () => {
      const { store } = harness()

      expect(isOk(await store.authorize('rt-new'))).toBe(true)

      expect(await store.load()).toEqual({
        success: true,
        value: { refreshToken: 'rt-new', access: null, renewedAt: null, version: 1 },
      })
    })

    it('writes nothing when it cannot read what is there', async () => {
      const { repository, store } = harness()
      repository.load = async () => err(new DatabaseQueryError())

      expect(isErr(await store.authorize('rt-new'))).toBe(true)
      expect(repository.rows.size).toBe(0)
    })

    it.each([
      ['the save fails', err(new DatabaseQueryError())],
      ['another worker saved in between', { success: true as const, value: null }],
    ])('never claims success when %s', async (_label, outcome) => {
      const { repository, store } = harness()
      repository.save = async () => outcome

      const authorized = await store.authorize('rt-new')

      expect(isErr(authorized) && authorized.error.reason).toBe('token_store_unavailable')
    })

    it('drops the access token of the previous approval', async () => {
      const { store } = harness()
      await store.save(tokens, null)

      await store.authorize('rt-new')

      expect(await store.load()).toMatchObject({ value: { refreshToken: 'rt-new', access: null, version: 2 } })
    })
  })
})
