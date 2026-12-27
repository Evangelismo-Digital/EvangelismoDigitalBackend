/**
 * Regression — a test-built Constant Contact stack reached the REAL provider.
 *
 * What broke: the factory was meant to honour CTCT_API_BASE_URL and
 * CTCT_AUTH_TOKEN_URL, but an edit that silently failed to apply left it on the
 * hard-coded hosts. The end-to-end suite pointed both at its mock server and the
 * worker still called https://authz.constantcontact.com with fake credentials —
 * answered `invalid_client`, which is how it surfaced. The default suites must
 * never reach the provider, and a stub that is ignored makes every "mocked" e2e
 * result meaningless.
 *
 * This runs the real factory with every I/O collaborator faked and asserts which
 * URLs its HTTP clients are aimed at — no socket is opened. The counterweight
 * proves the fix did not overshoot: with the overrides unset, production still
 * talks to Constant Contact's own hosts.
 *
 * Defect: CTCT-SIGNUP-2 (caught mid-implementation, 2026-12-21).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ok, isOk } from '@common/utils/result'

const { urls } = vi.hoisted(() => ({ urls: [] as string[] }))

vi.mock('@infra/http/axios', () => ({
  createHttpClient: () => ({
    post: async (url: string) => {
      urls.push(url)
      return { status: 200, data: { access_token: 'at', expires_in: 3600 }, headers: {} }
    },
    get: async (url: string) => {
      urls.push(url)
      return { status: 200, data: { list_id: 'x', name: 'other', lists: [] }, headers: {} }
    },
  }),
}))
vi.mock('@infra/database/prisma', () => ({ prisma: {} }))
vi.mock('@infra/redis/clients/clients', () => ({
  getRedisCache: () => ({
    get: async () => null,
    set: async () => 'OK',
    multi: () => ({ incr: () => ({ pexpireat: () => ({ exec: async () => [[null, 1]] }) }) }),
  }),
}))
vi.mock('@infra/rate-limiter/redis-rate-limiter', () => ({
  EnumProviderConfig: { CONSTANT_CONTACT_API: 'constantContactApi' },
  RedisRateLimiter: { getInstance: () => ({ tryConsume: async () => true }) },
}))
vi.mock('@infra/distributed-lock/distributed-lock', () => ({
  DistributedLock: { acquire: async () => 'lock', release: async () => {} },
}))
vi.mock('@modules/marketing/repositories/prisma-constant-contact-credential.repository', () => ({
  PrismaConstantContactCredentialRepository: class {
    load = async () => ok(null)
    save = async () => ok(1)
  },
}))

import { env } from '@config/env/index'
import { makeConstantContactProvider } from './make-marketing-signup-runtime'

const config = {
  clientId: 'id',
  clientSecret: 'secret',
  refreshTokenSeed: 'seed',
  listId: '0b5f8a52-1d0e-4c55-9a3e-2f6b7d1c9e40',
  encryptionKey: Buffer.alloc(32, 3),
}
const overrides = { api: env.CTCT_API_BASE_URL, token: env.CTCT_AUTH_TOKEN_URL }

async function urlsUsedBy(): Promise<string[]> {
  urls.length = 0
  const { tokens, preflight } = makeConstantContactProvider(config)
  const token = await tokens.getAccessToken()
  if (isOk(token)) await preflight.verify(token.value)
  return [...urls]
}

describe('the Constant Contact stack a test builds', () => {
  afterEach(() => {
    env.CTCT_API_BASE_URL = overrides.api
    env.CTCT_AUTH_TOKEN_URL = overrides.token
  })

  it('is aimed at the configured stub endpoints, never the real hosts', async () => {
    env.CTCT_API_BASE_URL = 'http://stub.test'
    env.CTCT_AUTH_TOKEN_URL = 'http://stub.test/oauth2/default/v1/token'

    const used = await urlsUsedBy()

    expect(used[0]).toBe('http://stub.test/oauth2/default/v1/token')
    expect(used[1]).toBe(`http://stub.test/v3/contact_lists/${config.listId}`)
    expect(used.join(' ')).not.toMatch(/constantcontact\.com|api\.cc\.email/)
  })

  it('still targets Constant Contact itself when no override is set (production)', async () => {
    env.CTCT_API_BASE_URL = undefined
    env.CTCT_AUTH_TOKEN_URL = undefined

    const used = await urlsUsedBy()

    expect(used[0]).toBe('https://authz.constantcontact.com/oauth2/default/v1/token')
    expect(used[1]).toBe(`https://api.cc.email/v3/contact_lists/${config.listId}`)
  })
})
