/**
 * Integration — the resilient ADDRESS provider chain (raw providers + resilient
 * decorators + ResilientAddressProvider) wired to a REAL Redis rate-limiter
 * (docker-compose). Only the outermost HTTP hop (axios) is stubbed.
 *
 * This is the deterministic counterpart of api-providers-fallback-strategy.e2e
 * (which hits the live APIs and is excluded from CI).
 *
 * Needs the compose stack up. Runs in CI and before every push (project `integration`).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { AxiosError } from 'axios'
import type { Redis } from 'ioredis'

const { gets } = vi.hoisted(() => ({ gets: [] as Mock[] }))
vi.mock('@infra/http/axios', () => ({
  createHttpClient: vi.fn(() => {
    const get = vi.fn()
    gets.push(get)
    return { get }
  }),
}))

import { AwesomeApiProvider } from './awesome-api-provider'
import { BrasilApiProvider } from './brasil-api-provider'
import { ViaCepProvider } from './viaCep-provider'
import { ResilientAddressProviderDecorator } from './decorators/resilient-address-provider.decorator'
import { ResilientAddressProvider } from './resilient-address-provider'
import { RedisRateLimiter, EnumProviderConfig } from '@infra/rate-limiter/redis-rate-limiter'
import { getRedisCache, closeAllRedisConnections } from '@infra/redis/clients/clients'
import { isOk, isErr } from '@common/utils/result'
import { InvalidCepError } from '@modules/churches/errors/invalid-cep-error'
import { ProviderRateLimitError } from '@common/errors/infrastructure/provider-rate-limit-error'

const CEP = '01310100'

function axiosError(status: number): AxiosError {
  return {
    name: 'AxiosError',
    message: `Request failed with status code ${status}`,
    isAxiosError: true,
    response: { status, data: {}, statusText: '', headers: {}, config: { url: `/${CEP}` } as never },
    config: { url: `/${CEP}` } as never,
    toJSON: () => ({}),
  } as AxiosError
}

const AWESOME_OK = {
  cep: CEP,
  address_name: 'Avenida Paulista',
  district: 'Bela Vista',
  city: 'São Paulo',
  state: 'SP',
  lat: '-23.561',
  lng: '-46.656',
}
const BRASIL_OK = {
  cep: CEP,
  street: 'Avenida Paulista',
  neighborhood: 'Bela Vista',
  city: 'São Paulo',
  state: 'SP',
  service: 'open-cep',
}

let rlConn: Redis
let awesomeGet: Mock
let brasilGet: Mock
let viacepGet: Mock
let chain: ResilientAddressProvider

beforeAll(async () => {
  rlConn = getRedisCache()
  if (rlConn.status !== 'ready') await new Promise<void>((r) => rlConn.once('ready', () => r()))
})

beforeEach(async () => {
  gets.length = 0
  await RedisRateLimiter.destroyInstance()
  const keys = await rlConn.keys('ratelimit:*')
  if (keys.length) await rlConn.del(...keys)

  const awesome = new ResilientAddressProviderDecorator(
    new AwesomeApiProvider({ apiUrl: 'https://awesomeapi.test', apiToken: 't' }),
    rlConn,
  )
  const brasil = new ResilientAddressProviderDecorator(
    new BrasilApiProvider({ apiUrl: 'https://brasilapi.test' }),
    rlConn,
  )
  const viacep = new ResilientAddressProviderDecorator(new ViaCepProvider({ apiUrl: 'https://viacep.test' }), rlConn)
  ;[awesomeGet, brasilGet, viacepGet] = gets
  chain = new ResilientAddressProvider([awesome, brasil, viacep])
})

afterEach(async () => {
  await RedisRateLimiter.destroyInstance()
  const keys = await rlConn.keys('ratelimit:*')
  if (keys.length) await rlConn.del(...keys)
})

afterAll(async () => {
  await closeAllRedisConnections()
})

describe('ResilientAddressProvider chain (integration, real Redis rate-limiter)', () => {
  it('fast path: first provider answers, the rest are never called', async () => {
    awesomeGet.mockResolvedValue({ data: AWESOME_OK })

    const result = await chain.fetchAddress(CEP)

    expect(isOk(result)).toBe(true)
    if (isOk(result)) expect(result.value?.providerName).toBe('AwesomeAPI')
    expect(brasilGet).not.toHaveBeenCalled()
    expect(viacepGet).not.toHaveBeenCalled()
  })

  it('advances past a RETRYABLE failure (HTTP 429) to the next provider', async () => {
    awesomeGet.mockRejectedValue(axiosError(429))
    brasilGet.mockResolvedValue({ data: BRASIL_OK })

    const result = await chain.fetchAddress(CEP)

    expect(isOk(result)).toBe(true)
    if (isOk(result)) expect(result.value?.providerName).toBe('BrasilAPI')
    // decorator retried Awesome up to maxRetries before giving up
    expect(awesomeGet.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(viacepGet).not.toHaveBeenCalled()
  })

  it('when every provider reports 404 the chain resolves to InvalidCepError', async () => {
    awesomeGet.mockRejectedValue(axiosError(404))
    brasilGet.mockRejectedValue(axiosError(404))
    viacepGet.mockRejectedValue(axiosError(404))

    const result = await chain.fetchAddress(CEP)

    expect(isErr(result)).toBe(true)
    if (isErr(result)) expect(result.error).toBeInstanceOf(InvalidCepError)
    expect(viacepGet).toHaveBeenCalled()
  })

  it('when every provider is rate-limited the chain returns the last RETRYABLE error', async () => {
    awesomeGet.mockRejectedValue(axiosError(429))
    brasilGet.mockRejectedValue(axiosError(429))
    viacepGet.mockRejectedValue(axiosError(429))

    const result = await chain.fetchAddress(CEP)

    expect(isErr(result)).toBe(true)
    if (isErr(result)) {
      expect(result.error).toBeInstanceOf(ProviderRateLimitError)
      expect(result.error.failureMode).toBe('RETRYABLE')
    }
  })

  it('a real Redis rate-limit rejection on a downstream provider is treated as RETRYABLE and short-circuits it', async () => {
    // ViaCEP's bucket holds 1 token per 1s, so this assertion is only meaningful
    // while the bucket is still empty when the chain reaches ViaCEP.
    //
    // Draining it up front used to leave the two upstream providers' retries and
    // exponential backoff (~200ms, and unbounded under load) inside that 1s
    // window — if the bucket refilled first, ViaCEP was allowed and the test
    // failed for reasons unrelated to what it checks. Two changes make it
    // deterministic: the upstream providers fail with 404, which maps to
    // NOT_FOUND and returns from the decorator immediately (no retry, no
    // backoff), and the drain happens *inside* BrasilAPI's call — microseconds
    // before ViaCEP's decorator consults the limiter.
    awesomeGet.mockRejectedValue(axiosError(404))
    brasilGet.mockImplementation(async () => {
      const consumed = await RedisRateLimiter.getInstance(rlConn).tryConsume(EnumProviderConfig.VIACEP_ADDRESS)
      expect(consumed).toBe(true)
      throw axiosError(404)
    })
    viacepGet.mockResolvedValue({
      data: { cep: CEP, logradouro: 'Av Paulista', bairro: 'Bela Vista', localidade: 'SP', uf: 'SP' },
    })

    const result = await chain.fetchAddress(CEP)

    // ViaCEP's decorator never issued the HTTP call — the limiter rejected it first.
    expect(viacepGet).not.toHaveBeenCalled()
    expect(isErr(result)).toBe(true)
    if (isErr(result)) expect(result.error).toBeInstanceOf(ProviderRateLimitError)
  })
})
