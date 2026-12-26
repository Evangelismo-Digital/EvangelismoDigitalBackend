import { afterEach, describe, expect, it, vi } from 'vitest'
import { ok, err, isOk, Result } from '@common/utils/result'
import { logger } from '@infra/logger'
import { InMemoryConstantContactCredentialRepository } from '@modules/marketing/repositories/in-memory-constant-contact-credential.repository'
import { ConstantContactError } from './errors/constant-contact-error'
import { ConstantContactTokenGrant } from './constant-contact-oauth-client'
import { EncryptedTokenStore } from './encrypted-token-store'
import { ConstantContactTokenManager } from './constant-contact-token-manager'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
type Grant = Result<ConstantContactTokenGrant, ConstantContactError>

/** One database, one lock and one Constant Contact, shared by any number of workers. */
function world(options: { seed?: string } = { seed: 'rt-seed' }) {
  let now = Date.parse('2026-12-26T12:00:00Z')
  let issued = 0
  const replies: Grant[] = []
  const repository = new InMemoryConstantContactCredentialRepository()
  const store = new EncryptedTokenStore(repository, Buffer.alloc(32, 9))
  const refresh = vi.fn(async (_refreshToken: string): Promise<Grant> => {
    issued += 1
    return replies.shift() ?? ok({ accessToken: `at-${issued}`, expiresInMs: DAY })
  })
  const lock = {
    holder: null as string | null,
    acquire: vi.fn(async () => (lock.holder ? null : (lock.holder = 'held'))),
    release: vi.fn(async () => {
      lock.holder = null
    }),
  }
  const sleep = vi.fn(async () => {})
  const worker = (seed = options.seed) =>
    new ConstantContactTokenManager({ oauth: { refresh }, store, lock, seed, now: () => now, sleep })

  return { worker, refresh, repository, store, lock, sleep, replies, advance: (ms: number) => (now += ms) }
}

const token = (result: Result<string, ConstantContactError>) => (isOk(result) ? result.value : result.error.reason)
const fails = (reason: ConstructorParameters<typeof ConstantContactError>[0]): Grant =>
  err(new ConstantContactError(reason))
const stored = async (store: EncryptedTokenStore) => {
  const loaded = await store.load()
  return isOk(loaded) ? loaded.value : null
}

describe('ConstantContactTokenManager', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('getting an access token', () => {
    it('starts from the env seed, then keeps everything encrypted in the database', async () => {
      const { worker, refresh, repository, store } = world()

      expect(token(await worker().getAccessToken())).toBe('at-1')

      expect(refresh).toHaveBeenCalledExactlyOnceWith('rt-seed')
      expect(JSON.stringify([...repository.rows.values()])).not.toMatch(/rt-seed|at-1/)
      expect(await stored(store)).toMatchObject({
        refreshToken: 'rt-seed',
        access: { token: 'at-1', expiresAt: new Date('2026-12-27T12:00:00Z') },
        renewedAt: new Date('2026-12-26T12:00:00Z'),
      })
    })

    it.each([
      ['61 s before it expires', DAY - 61_000, 'at-1'],
      ['exactly 60 s before', DAY - 60_000, 'at-2'],
      ['after it expired', DAY + 1, 'at-2'],
    ])('reuses the token until a minute before expiry: %s', async (_label, elapsed, expected) => {
      const { worker, advance } = world()
      const manager = worker()
      await manager.getAccessToken()
      advance(elapsed)

      expect(token(await manager.getAccessToken())).toBe(expected)
    })

    it('uses a smaller margin for a short-lived token, instead of renewing on every call', async () => {
      const { worker, replies, advance, refresh } = world()
      replies.push(ok({ accessToken: 'short', expiresInMs: 40_000 }))
      const manager = worker()
      await manager.getAccessToken()

      advance(29_000)
      expect(token(await manager.getAccessToken())).toBe('short')
      advance(1_000)
      expect(token(await manager.getAccessToken())).toBe('at-2')
      expect(refresh).toHaveBeenCalledTimes(2)
    })

    it('is shared: a second worker, or a restarted one, uses the same token without asking for another', async () => {
      const { worker, refresh, lock } = world()
      await worker().getAccessToken()

      expect(token(await worker().getAccessToken())).toBe('at-1')
      expect(refresh).toHaveBeenCalledTimes(1)
      expect(lock.acquire).toHaveBeenCalledTimes(1)
    })

    it('answers from memory from then on, without reading the database for every signup', async () => {
      const { worker, repository } = world()
      await worker().getAccessToken()
      const load = vi.spyOn(repository, 'load')
      const restarted = worker()

      await restarted.getAccessToken()
      await restarted.getAccessToken()

      expect(load).toHaveBeenCalledTimes(1)
    })

    it('uses a stored token whose renewal date is unknown', async () => {
      const { worker, store, refresh } = world()
      const access = { token: 'at-stored', expiresAt: new Date('2026-12-26T13:00:00Z') }
      await store.save({ refreshToken: 'rt-stored', access, renewedAt: null }, null)

      expect(token(await worker().getAccessToken())).toBe('at-stored')
      expect(refresh).not.toHaveBeenCalled()
    })

    it('asks once when many signups need a token at the same moment', async () => {
      const { worker, refresh, lock } = world()
      const manager = worker()

      const results = await Promise.all([manager.getAccessToken(), manager.getAccessToken(), manager.getAccessToken()])

      expect(results.map(token)).toEqual(['at-1', 'at-1', 'at-1'])
      expect(refresh).toHaveBeenCalledTimes(1)
      expect(lock.holder).toBeNull()
    })

    it('leaves the renewal to the worker already doing it', async () => {
      const { worker, refresh, lock } = world()
      lock.holder = 'another worker'

      expect(token(await worker().getAccessToken())).toBe('refresh_in_progress')
      expect(refresh).not.toHaveBeenCalled()
    })

    it('uses the token another worker saved while this one was getting the lock', async () => {
      const { worker, refresh, lock } = world()
      lock.acquire.mockImplementationOnce(async () => {
        await worker().getAccessToken()
        return 'held'
      })

      expect(token(await worker().getAccessToken())).toBe('at-1')
      expect(refresh).toHaveBeenCalledTimes(1)
    })

    it('gives the lock back and tries again next time when a renewal fails', async () => {
      const { worker, replies, lock } = world()
      replies.push(fails('provider_unavailable'))
      const manager = worker()

      expect(token(await manager.getAccessToken())).toBe('provider_unavailable')
      expect(lock.holder).toBeNull()
      expect(token(await manager.getAccessToken())).toBe('at-2')
    })
  })

  describe('a token refused before its time (401)', () => {
    it('is renewed, even though the database still holds it as valid', async () => {
      const { worker, refresh } = world()
      const manager = worker()
      await manager.getAccessToken()

      manager.invalidate('at-1')

      expect(token(await manager.getAccessToken())).toBe('at-2')
      expect(refresh).toHaveBeenCalledTimes(2)
    })

    it('is not renewed again when another worker already did', async () => {
      const { worker, refresh } = world()
      const [slow, fast] = [worker(), worker()]
      await slow.getAccessToken()
      await fast.getAccessToken()
      fast.invalidate('at-1')
      await fast.getAccessToken()

      slow.invalidate('at-1')

      expect(token(await slow.getAccessToken())).toBe('at-2')
      expect(refresh).toHaveBeenCalledTimes(2)
    })

    it('ignores a refusal of a token this worker no longer uses', async () => {
      const { worker, refresh, repository } = world()
      const manager = worker()
      manager.invalidate('from-before-the-restart')
      await manager.getAccessToken()
      const load = vi.spyOn(repository, 'load')

      manager.invalidate('some-older-token')

      expect(token(await manager.getAccessToken())).toBe('at-1')
      expect(load).not.toHaveBeenCalled()
      expect(refresh).toHaveBeenCalledTimes(1)
    })
  })

  describe('renewing ahead of time', () => {
    it('does nothing while more than an hour is left, and renews from then on', async () => {
      const { worker, advance, refresh } = world()
      const manager = worker()
      await manager.getAccessToken()

      advance(23 * HOUR - 1)
      expect(isOk(await manager.renewAhead())).toBe(true)
      expect(refresh).toHaveBeenCalledTimes(1)
      advance(1)
      expect(isOk(await manager.renewAhead())).toBe(true)
      expect(refresh).toHaveBeenCalledTimes(2)
      expect(token(await manager.getAccessToken())).toBe('at-2')
    })

    it('keeps the tokens alive through 200 days without a single signup, about once a day', async () => {
      const { worker, advance, refresh, store } = world()
      const manager = worker()
      let longestGap = 0
      for (let sweep = 0; sweep < (200 * DAY) / (30 * MINUTE); sweep++) {
        const before = (await stored(store))?.renewedAt?.getTime()
        await manager.renewAhead()
        const after = (await stored(store))?.renewedAt?.getTime()
        if (before && after && after !== before) longestGap = Math.max(longestGap, after - before)
        advance(30 * MINUTE)
      }

      expect(refresh.mock.calls.length).toBeGreaterThan(195)
      expect(refresh.mock.calls.length).toBeLessThan(215)
      expect(longestGap).toBeLessThanOrEqual(DAY)
    })

    it('reports the failure and still serves the current token', async () => {
      const { worker, advance, replies } = world()
      const manager = worker()
      await manager.getAccessToken()
      advance(23.5 * HOUR)
      replies.push(fails('timeout'))

      const renewed = await manager.renewAhead()

      expect(!isOk(renewed) && renewed.error.reason).toBe('timeout')
      expect(token(await manager.getAccessToken())).toBe('at-1')
    })
  })

  describe('when Constant Contact replaces the refresh token', () => {
    const rotated = (accessToken: string, refreshToken: string): Grant =>
      ok({ accessToken, expiresInMs: DAY, refreshToken })

    it('uses the new one from then on, in every worker', async () => {
      const { worker, replies, refresh, advance } = world()
      replies.push(rotated('at-1', 'rt-2'))
      await worker().getAccessToken()
      advance(DAY)

      await worker().getAccessToken()

      expect(refresh.mock.calls).toEqual([['rt-seed'], ['rt-2']])
    })

    it('retries a failed save before trusting it is lost', async () => {
      const { worker, replies, repository, store, sleep } = world()
      replies.push(rotated('at-1', 'rt-2'))
      const save = vi.spyOn(repository, 'save').mockResolvedValueOnce(err(new ConstantContactError('timeout')))

      expect(token(await worker().getAccessToken())).toBe('at-1')

      expect(save).toHaveBeenCalledTimes(2)
      expect(sleep).toHaveBeenCalledExactlyOnceWith(200)
      expect(await stored(store)).toMatchObject({ refreshToken: 'rt-2' })
    })

    it('keeps working from memory while the database is down, and saves it at the next sweep', async () => {
      const { worker, replies, repository, store, refresh, advance, sleep } = world()
      const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined)
      replies.push(rotated('at-1', 'rt-2'))
      const save = vi.spyOn(repository, 'save').mockResolvedValue(err(new ConstantContactError('timeout')))
      const manager = worker()

      expect(token(await manager.getAccessToken())).toBe('at-1')
      expect(save).toHaveBeenCalledTimes(3)
      expect(sleep.mock.calls).toEqual([[200], [400]])
      expect(error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('ainda não foram salvos'))
      expect(JSON.stringify(error.mock.calls)).not.toMatch(/rt-2|at-1/)

      save.mockRestore()
      await manager.renewAhead()
      expect(await stored(store)).toMatchObject({ refreshToken: 'rt-2', access: { token: 'at-1' } })
      expect(refresh).toHaveBeenCalledTimes(1)
      advance(DAY)
      await manager.getAccessToken()
      expect(refresh).toHaveBeenLastCalledWith('rt-2')
    })
  })

  it('really waits between two tries to save', async () => {
    vi.useFakeTimers()
    const { refresh, store, lock, repository } = world()
    const save = vi.spyOn(repository, 'save').mockResolvedValueOnce(err(new ConstantContactError('timeout')))
    const pending = new ConstantContactTokenManager({ oauth: { refresh }, store, lock, seed: 'rt' }).getAccessToken()

    await vi.advanceTimersByTimeAsync(199)
    expect(save).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)

    expect(token(await pending)).toBe('at-1')
    expect(save).toHaveBeenCalledTimes(2)
  })

  describe('when two workers renew at once (the lock was lost)', () => {
    it('keeps its own token when the one saved first brings no access token', async () => {
      const { worker, repository, store } = world()
      const save = repository.save.bind(repository)
      vi.spyOn(repository, 'save').mockImplementationOnce(async (id, credential, version) => {
        await store.authorize('rt-new-approval')
        return save(id, credential, version)
      })

      expect(token(await worker().getAccessToken())).toBe('at-1')
      expect(await stored(store)).toMatchObject({ refreshToken: 'rt-new-approval' })
    })

    it('the one that saves second uses what the first one saved', async () => {
      const { worker, refresh, repository, store } = world()
      const save = repository.save.bind(repository)
      vi.spyOn(repository, 'save').mockImplementationOnce(async (id, credential, version) => {
        await store.save(
          {
            refreshToken: 'rt-winner',
            access: { token: 'at-winner', expiresAt: new Date('2026-12-27T12:00:00Z') },
            renewedAt: new Date('2026-12-26T12:00:00Z'),
          },
          null,
        )
        return save(id, credential, version)
      })

      expect(token(await worker().getAccessToken())).toBe('at-winner')
      expect(refresh).toHaveBeenCalledTimes(1)
      expect(await stored(store)).toMatchObject({ refreshToken: 'rt-winner' })
    })
  })

  describe('when the refresh token is refused', () => {
    it('tries the one another worker has just saved before giving up', async () => {
      const { worker, refresh, store } = world()
      refresh.mockImplementationOnce(async () => {
        await store.save({ refreshToken: 'rt-newer', access: null, renewedAt: null }, null)
        return fails('invalid_grant')
      })

      expect(token(await worker().getAccessToken())).toBe('at-1')
      expect(refresh.mock.calls).toEqual([['rt-seed'], ['rt-newer']])
      expect(await stored(store)).toMatchObject({ refreshToken: 'rt-newer', access: { token: 'at-1' } })
    })

    it('accepts a new CTCT_REFRESH_TOKEN put in the settings, so a server can be fixed without a browser', async () => {
      const { worker, refresh, store, replies, advance } = world()
      await worker().getAccessToken()
      advance(DAY)
      replies.push(fails('invalid_grant'))

      expect(token(await worker('rt-new-approval').getAccessToken())).toBe('at-3')
      expect(refresh.mock.calls.slice(1)).toEqual([['rt-seed'], ['rt-new-approval']])
      expect(await stored(store)).toMatchObject({ refreshToken: 'rt-new-approval' })
    })

    it('says so in the log, without the tokens', async () => {
      const { worker, replies, advance } = world()
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
      await worker().getAccessToken()
      advance(DAY)
      replies.push(fails('invalid_grant'))

      await worker('rt-new-approval').getAccessToken()

      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('recusou o refresh token'))
      expect(JSON.stringify(warn.mock.calls)).not.toContain('rt-')
    })

    it('goes back to the settings when a replaced token was never saved', async () => {
      const { worker, replies, repository, refresh, advance } = world()
      vi.spyOn(logger, 'error').mockImplementation(() => undefined)
      replies.push(ok({ accessToken: 'at-1', expiresInMs: DAY, refreshToken: 'rt-2' }), fails('invalid_grant'))
      vi.spyOn(repository, 'save').mockResolvedValue(err(new ConstantContactError('timeout')))
      const manager = worker()
      await manager.getAccessToken()
      advance(DAY)

      expect(token(await manager.getAccessToken())).toBe('at-3')
      expect(refresh.mock.calls).toEqual([['rt-seed'], ['rt-2'], ['rt-seed']])
    })

    it('stops there when the database cannot say whether a newer one exists', async () => {
      const { worker, repository, replies, refresh, advance } = world()
      await worker().getAccessToken()
      advance(DAY)
      replies.push(fails('invalid_grant'))
      const load = repository.load.bind(repository)
      vi.spyOn(repository, 'load')
        .mockImplementationOnce(load)
        .mockImplementationOnce(load)
        .mockResolvedValueOnce(err(new ConstantContactError('timeout')))

      expect(token(await worker('rt-new-approval').getAccessToken())).toBe('invalid_grant')
      expect(refresh).toHaveBeenCalledTimes(2)
    })

    it('gives up when nothing else is left to try', async () => {
      const { worker, refresh, replies } = world()
      replies.push(fails('invalid_grant'))

      expect(token(await worker().getAccessToken())).toBe('invalid_grant')
      expect(refresh).toHaveBeenCalledTimes(1)
    })

    it('does not go looking for another token on any other failure', async () => {
      const { worker, refresh, replies, advance } = world()
      await worker().getAccessToken()
      advance(DAY)
      replies.push(fails('invalid_client'))

      expect(token(await worker('rt-other').getAccessToken())).toBe('invalid_client')
      expect(refresh).toHaveBeenCalledTimes(2)
    })
  })

  it('needs a refresh token: nothing stored and no seed', async () => {
    const { worker, refresh } = world({})

    expect(token(await worker().getAccessToken())).toBe('missing_refresh_token')
    expect(refresh).not.toHaveBeenCalled()
  })

  it('never falls back to the seed when the stored token cannot be opened', async () => {
    const { worker, repository, refresh } = world()
    await new EncryptedTokenStore(repository, Buffer.alloc(32, 1)).authorize('rt-other-key')

    expect(token(await worker().getAccessToken())).toBe('token_store_unreadable')
    expect(refresh).not.toHaveBeenCalled()
  })

  it('reports a database outage without asking Constant Contact for anything', async () => {
    const { worker, repository, refresh } = world()
    vi.spyOn(repository, 'load').mockResolvedValueOnce(err(new ConstantContactError('timeout')))

    expect(token(await worker().getAccessToken())).toBe('token_store_unavailable')
    expect(refresh).not.toHaveBeenCalled()
  })
})
