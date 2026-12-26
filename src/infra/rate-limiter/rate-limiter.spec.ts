import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

// 1. Mock Environment Variables
vi.mock('@lib/env', () => ({
  env: {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent', // Silencia logs durante testes
    REDIS_HOST: 'localhost',
    REDIS_PORT: 6379,
  },
}))

// 2. Mock Logger
vi.mock('@infra/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))

// 3. Mock IORedis (Função tradicional para permitir 'new')
const mockRedisQuit = vi.fn().mockResolvedValue('OK')
vi.mock('ioredis', () => {
  const RedisMock = vi.fn().mockImplementation(function () {
    return {
      quit: mockRedisQuit,
    }
  })
  return {
    default: RedisMock,
    Redis: RedisMock,
  }
})

// 4. Mock rate-limiter-flexible
const mockConsume = vi.fn()
vi.mock('rate-limiter-flexible', () => {
  return {
    RateLimiterRedis: vi.fn().mockImplementation(function () {
      return {
        consume: mockConsume,
      }
    }),
  }
})

// Imports reais após mocks
import Redis from 'ioredis'
import { RateLimiterRedis } from 'rate-limiter-flexible'
import { RedisRateLimiter, EnumProviderConfig } from './redis-rate-limiter'
import { logger } from '@infra/logger'

describe('RedisRateLimiter Unit Tests', () => {
  let redisClient: Redis

  beforeEach(() => {
    vi.clearAllMocks()
    // Reset do Singleton hackeando a propriedade privada
    ;(RedisRateLimiter as any).instance = undefined
    // The outage episode is shared static state; without this, the first test to
    // trigger a fail-open silences the degraded warning for every later one.
    ;(RedisRateLimiter as any).outage.reset()
    redisClient = new Redis()
  })

  describe('Singleton Pattern', () => {
    it('should return the same instance when called multiple times', () => {
      const instance1 = RedisRateLimiter.getInstance(redisClient)
      const instance2 = RedisRateLimiter.getInstance(redisClient)

      expect(instance1).toBe(instance2)
    })
  })

  describe('tryConsume (Fluxos Principais)', () => {
    it('should allow request (return true) when points are available', async () => {
      const limiter = RedisRateLimiter.getInstance(redisClient)

      // Mock sucesso no consume
      mockConsume.mockResolvedValue({ remainingPoints: 1 })

      const result = await limiter.tryConsume(EnumProviderConfig.VIACEP_ADDRESS)

      expect(result).toBe(true)
      expect(mockConsume).toHaveBeenCalledWith('global', 1)
    })

    it('should block request (return false) when rate limit exceeded', async () => {
      const limiter = RedisRateLimiter.getInstance(redisClient)

      // Mock rejeição padrão da lib (objeto com remainingPoints)
      const rateLimitError = { remainingPoints: 0, msBeforeNext: 1000 }
      mockConsume.mockRejectedValue(rateLimitError)

      const result = await limiter.tryConsume(EnumProviderConfig.VIACEP_ADDRESS)

      expect(result).toBe(false)
      // Não deve logar erro de infraestrutura neste caso
      expect(logger.error).not.toHaveBeenCalled()
      // Nem tratar o sucesso como fail-open: as métricas são `null` quando
      // METRICS_ENABLED está desligado, então um `?.` removido lançaria dentro do
      // try e esta chamada bem-sucedida viraria uma degradação silenciosa.
      expect(logger.warn).not.toHaveBeenCalled()
    })

    it('should allow request (return true) and log WARN on infrastructure failure (Fail-Open)', async () => {
      const limiter = RedisRateLimiter.getInstance(redisClient)

      // Mock erro genérico (ex: Redis caiu)
      const infraError = new Error('Connection Lost')
      mockConsume.mockRejectedValue(infraError)

      const result = await limiter.tryConsume(EnumProviderConfig.VIACEP_ADDRESS)

      expect(result).toBe(true) // Estratégia Fail-Open

      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          err: infraError,
          mode: 'fail-open',
          provider: EnumProviderConfig.VIACEP_ADDRESS,
        }),
        expect.stringContaining('RedisRateLimiter com erro: Redis não disponível, permitindo requisições (fail-open).'),
      )
    })
  })

  describe('rejection classification (fail-closed vs fail-open)', () => {
    // The single most consequential branch in this file. `rate-limiter-flexible`
    // signals "over the limit" by rejecting with a RateLimiterRes carrying a
    // numeric `remainingPoints`, and signals a Redis outage by rejecting with a
    // real Error. Only the shape tells them apart — and getting it wrong either
    // denies live traffic during an outage or lets traffic through over quota.
    it.each([
      ['a plain Error (Redis down)', new Error('Redis unavailable')],
      ['null', null],
      ['undefined', undefined],
      ['a string', 'boom'],
      ['an object with no remainingPoints', { message: 'nope' }],
      ['remainingPoints that is not a number', { remainingPoints: 'many' }],
    ])('fails OPEN for %s', async (_label, rejection) => {
      const limiter = RedisRateLimiter.getInstance(redisClient)
      mockConsume.mockRejectedValueOnce(rejection)

      await expect(limiter.tryConsume(EnumProviderConfig.VIACEP_ADDRESS)).resolves.toBe(true)
    })

    it.each([
      ['zero points left', { remainingPoints: 0 }],
      ['a positive count', { remainingPoints: 3 }],
    ])('fails CLOSED for a real rate-limit response with %s', async (_label, rejection) => {
      const limiter = RedisRateLimiter.getInstance(redisClient)
      mockConsume.mockRejectedValueOnce(rejection)

      await expect(limiter.tryConsume(EnumProviderConfig.VIACEP_ADDRESS)).resolves.toBe(false)
    })

    it('does not log an outage warning for an ordinary rate-limit rejection', async () => {
      // A busy provider is normal traffic shaping, not an infrastructure alert.
      const limiter = RedisRateLimiter.getInstance(redisClient)
      mockConsume.mockRejectedValueOnce({ remainingPoints: 0 })

      await limiter.tryConsume(EnumProviderConfig.VIACEP_ADDRESS)

      expect(logger.warn).not.toHaveBeenCalled()
    })

    it('still logs the outage details when a non-object is thrown', async () => {
      const limiter = RedisRateLimiter.getInstance(redisClient)
      mockConsume.mockRejectedValueOnce('a bare string')

      await limiter.tryConsume(EnumProviderConfig.VIACEP_ADDRESS)

      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ mode: 'fail-open', redisOutage: true }),
        expect.any(String),
      )
    })
  })

  describe('getLimiter (Configuração e Cache)', () => {
    it('should create a new limiter with correct config for a provider', async () => {
      const limiter = RedisRateLimiter.getInstance(redisClient) as any

      mockConsume.mockResolvedValue({})

      // Executa para triggerar a criação
      await limiter.tryConsume(EnumProviderConfig.LOCATION_IQ_GEOCODING)

      // Verifica se RateLimiterRedis foi instanciado com as configs corretas
      // LOCATION_IQ_GEOCODING tem points: 2, windowSeconds: 1
      expect(RateLimiterRedis).toHaveBeenCalledWith(
        expect.objectContaining({
          storeClient: redisClient,
          keyPrefix: `ratelimit:v1:${EnumProviderConfig.LOCATION_IQ_GEOCODING}`,
          points: 2,
          duration: 1,
        }),
      )
    })

    it('should reuse existing limiter instance for subsequent calls', async () => {
      const limiter = RedisRateLimiter.getInstance(redisClient)
      mockConsume.mockResolvedValue({})

      // Primeira chamada
      await limiter.tryConsume(EnumProviderConfig.NOMINATIM_GEOCODING)
      // Segunda chamada
      await limiter.tryConsume(EnumProviderConfig.NOMINATIM_GEOCODING)

      // Filtra chamadas ao construtor para este provider específico
      const callsForProvider = (RateLimiterRedis as any).mock.calls.filter((args: any[]) =>
        args[0].keyPrefix?.includes(EnumProviderConfig.NOMINATIM_GEOCODING),
      )
      expect(callsForProvider).toHaveLength(1)
    })
  })

  describe('the configured provider quotas', () => {
    // These are the real limits published by the upstream APIs. Exceeding them
    // risks blocks, extra cost, or outright suspension of the integration, so
    // each value is asserted rather than assumed — and the key prefix with them,
    // since a wrong prefix silently splits one global bucket into two.
    it.each([
      [EnumProviderConfig.AWESOME_API_ADDRESS, 'awesomeApiAddressProvider', 5],
      [EnumProviderConfig.VIACEP_ADDRESS, 'viacepAddressProvider', 1],
      [EnumProviderConfig.BRASIL_API_ADDRESS, 'brasilApiAddressProvider', 5],
      [EnumProviderConfig.NOMINATIM_GEOCODING, 'nominatimGeocodingProvider', 1],
      [EnumProviderConfig.LOCATION_IQ_GEOCODING, 'locationIqGeocodingProvider', 2],
      [EnumProviderConfig.GEOAPIFY_ROUTING, 'geoapifyRoutingProvider', 5],
      // 4 req/s per API key, shared by every consumer of the key.
      [EnumProviderConfig.CONSTANT_CONTACT_API, 'constantContactApi', 4],
    ])('builds %s with its published limit', async (provider, expectedKey, points) => {
      const limiter = RedisRateLimiter.getInstance(redisClient)
      mockConsume.mockResolvedValue({})

      await limiter.tryConsume(provider)

      expect(provider).toBe(expectedKey)
      expect(RateLimiterRedis).toHaveBeenCalledWith(
        expect.objectContaining({
          keyPrefix: `ratelimit:v1:${expectedKey}`,
          points,
          duration: 1,
        }),
      )
    })

    it('builds the OpenRouteService bucket per minute, matching its free-plan matrix quota', async () => {
      // ORS publishes its limit per minute (40 matrix requests), not per second:
      // `points: 40, duration: 1` would allow 2 400/min and burn the 500/day quota.
      const limiter = RedisRateLimiter.getInstance(redisClient)
      mockConsume.mockResolvedValue({})

      await limiter.tryConsume(EnumProviderConfig.OPENROUTESERVICE_ROUTING)

      expect(EnumProviderConfig.OPENROUTESERVICE_ROUTING).toBe('openRouteServiceRoutingProvider')
      expect(RateLimiterRedis).toHaveBeenCalledWith(
        expect.objectContaining({
          keyPrefix: 'ratelimit:v1:openRouteServiceRoutingProvider',
          points: 40,
          duration: 60,
        }),
      )
    })

    it('falls back to the restrictive default (10 per second) for a provider with no entry', async () => {
      const limiter = RedisRateLimiter.getInstance(redisClient)
      mockConsume.mockResolvedValue({})

      await limiter.tryConsume('unconfiguredProvider' as EnumProviderConfig)

      expect(RateLimiterRedis).toHaveBeenCalledWith(
        expect.objectContaining({ keyPrefix: 'ratelimit:v1:unconfiguredProvider', points: 10, duration: 1 }),
      )
    })

    it('lets a caller use its allowance immediately and never blocks beyond the window', async () => {
      // `execEvenly: false` — a caller may spend its points as soon as it wants
      // rather than being paced across the window, which matters because this
      // limiter sits inline in an HTTP request; pacing would add latency to a
      // request that is within quota.
      // `blockDuration: 0` — exceeding the limit denies that request only, and
      // does not lock the provider out for an extra penalty period.
      const limiter = RedisRateLimiter.getInstance(redisClient)
      mockConsume.mockResolvedValue({})

      await limiter.tryConsume(EnumProviderConfig.VIACEP_ADDRESS)

      expect(RateLimiterRedis).toHaveBeenCalledWith(expect.objectContaining({ execEvenly: false, blockDuration: 0 }))
    })
  })

  describe('Defensive Coding (Memory Leak Protection)', () => {
    it('stays quiet at exactly the threshold', async () => {
      // Pins `>` against `>=`: 49 planted + the one this call creates is exactly
      // 50, which is the threshold and not yet over it.
      const limiter = RedisRateLimiter.getInstance(redisClient) as any
      mockConsume.mockResolvedValue({})

      for (let i = 0; i < 49; i++) {
        limiter.limiters.set(`fake-provider-${i}`, {})
      }

      await limiter.tryConsume(EnumProviderConfig.VIACEP_ADDRESS)

      expect(limiter.limiters.size).toBe(50)
      expect(logger.warn).not.toHaveBeenCalled()
    })

    it('should log WARN if too many limiters are instantiated', async () => {
      const limiter = RedisRateLimiter.getInstance(redisClient) as any
      mockConsume.mockResolvedValue({})

      // Popula o mapa de limiters artificialmente
      for (let i = 0; i < 51; i++) {
        limiter.limiters.set(`fake-provider-${i}`, {})
      }

      // Próxima chamada deve disparar o aviso
      await limiter.tryConsume(EnumProviderConfig.VIACEP_ADDRESS)

      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ size: expect.any(Number) }),
        expect.stringContaining('ALERTA: Muitos RateLimiters instanciados'),
      )
    })
  })

  describe('destroy', () => {
    it('should clear limiters map and reset singleton instance', async () => {
      const limiter = RedisRateLimiter.getInstance(redisClient) as any

      // Adiciona um limiter
      mockConsume.mockResolvedValue({})
      await limiter.tryConsume(EnumProviderConfig.VIACEP_ADDRESS)
      expect(limiter.limiters.size).toBeGreaterThan(0)

      // Destrói usando o método estático
      await RedisRateLimiter.destroyInstance()

      // Verifica se o mapa foi limpo
      expect(limiter.limiters.size).toBe(0)

      // Verifica se a instância singleton foi resetada
      expect((RedisRateLimiter as any).instance).toBeNull()

      // Verifica se o logger foi chamado para cada provider
      expect(logger.debug).toHaveBeenCalledWith(
        { provider: EnumProviderConfig.VIACEP_ADDRESS },
        'Limpando RateLimiter do provider.',
      )
    })

    it('clears the outage episode, so the next outage still announces itself', async () => {
      // Without the reset in destroyInstance the episode outlives the limiter and
      // the throttle swallows the one warning that says an outage has started.
      const limiter = RedisRateLimiter.getInstance(redisClient)
      mockConsume.mockRejectedValue(new Error('Redis down'))
      await limiter.tryConsume(EnumProviderConfig.VIACEP_ADDRESS)

      RedisRateLimiter.destroyInstance()
      vi.clearAllMocks()

      await RedisRateLimiter.getInstance(redisClient).tryConsume(EnumProviderConfig.VIACEP_ADDRESS)

      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ mode: 'fail-open', redisOutage: true }),
        'RedisRateLimiter com erro: Redis não disponível, permitindo requisições (fail-open).',
      )
    })

    it('recovers silently when metrics are disabled', async () => {
      // Same reasoning as the success path above, for the recovery branch: the
      // recovered counter is null here, and reaching it without the optional
      // chaining would turn a recovery into another fail-open.
      const limiter = RedisRateLimiter.getInstance(redisClient)
      mockConsume.mockRejectedValueOnce(new Error('Redis down'))
      await limiter.tryConsume(EnumProviderConfig.VIACEP_ADDRESS)
      vi.clearAllMocks()

      mockConsume.mockResolvedValue({})
      await expect(limiter.tryConsume(EnumProviderConfig.VIACEP_ADDRESS)).resolves.toBe(true)

      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ provider: EnumProviderConfig.VIACEP_ADDRESS }),
        'RedisRateLimiter restabelecido: Redis disponível novamente.',
      )
      expect(logger.warn).not.toHaveBeenCalled()
    })

    it('should not throw error when destroying non-existent instance', () => {
      // Garante que não há instância
      ;(RedisRateLimiter as any).instance = null

      // Synchronous: destroyInstance only clears an in-process Map, and
      // declaring it async made every caller await a promise that resolved on
      // the next tick for no reason.
      expect(() => RedisRateLimiter.destroyInstance()).not.toThrow()

      expect(logger.debug).toHaveBeenCalledWith('Nenhuma instância de RedisRateLimiter para destruir.')
    })
  })

  describe('outage re-warning interval (REDIS_LOG_OUTAGE_INTERVAL_MS)', () => {
    const STILL_DEGRADED =
      'RedisRateLimiter continua degradado: Redis indisponível, permitindo requisições (fail-open).'

    afterEach(() => {
      vi.unstubAllEnvs()
      vi.useRealTimers()
    })

    /** Loads a fresh module so the interval is read from the stubbed environment. */
    async function outageAfter(elapsedMs: number) {
      vi.useFakeTimers()
      vi.resetModules()
      const { RedisRateLimiter: Fresh, EnumProviderConfig: Providers } = await import('./redis-rate-limiter.js')
      const { logger: freshLogger } = await import('../logger/index.js')
      mockConsume.mockRejectedValue(new Error('Connection Lost'))
      const limiter = Fresh.getInstance(new Redis())

      await limiter.tryConsume(Providers.VIACEP_ADDRESS)
      vi.advanceTimersByTime(elapsedMs)
      await limiter.tryConsume(Providers.VIACEP_ADDRESS)
      Fresh.destroyInstance()

      return vi.mocked(freshLogger.warn).mock.calls.filter(([, message]: unknown[]) => message === STILL_DEGRADED)
    }

    it('re-warns after the configured interval', async () => {
      vi.stubEnv('REDIS_LOG_OUTAGE_INTERVAL_MS', '5000')

      expect(await outageAfter(5_000)).toHaveLength(1)
    })

    it('stays quiet within the configured interval', async () => {
      vi.stubEnv('REDIS_LOG_OUTAGE_INTERVAL_MS', '5000')

      expect(await outageAfter(4_999)).toHaveLength(0)
    })

    it('re-warns every 30 s when the variable is unset', async () => {
      vi.stubEnv('REDIS_LOG_OUTAGE_INTERVAL_MS', undefined)

      expect(await outageAfter(30_000)).toHaveLength(1)
    })
  })
})
