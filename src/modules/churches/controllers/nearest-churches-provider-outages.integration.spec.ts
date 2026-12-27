/**
 * Integration — `GET /churches/nearest` while the outside APIs are slow, down or
 * answer garbage. The whole chain is real (HTTP clients, rate limits in Redis,
 * PostGIS); only the providers are played by a server on loopback.
 */
import request from 'supertest'
import type { PrismaClient } from '@prisma/client'
import type { Redis } from 'ioredis'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { startFakeHttpServer, type Answer } from '../../../testing/fake-http-server'

const NITEROI = { lat: -22.8968, lon: -43.1236 }
const json = (value: unknown): Answer => ({ body: JSON.stringify(value) })

type Provider = 'awesome' | 'brasil' | 'viacep' | 'nominatim' | 'locationiq' | 'geoapify' | 'openroute'

const matrixSize = (body: string) => (JSON.parse(body) as { targets: unknown[] }).targets.length
const metres = (count: number) => Array.from({ length: count }, (_, i) => 400 + i * 350)

/** What each provider answers on a good day. */
const HEALTHY: Record<Provider, (body: string) => Answer> = {
  awesome: () =>
    json({
      cep: '24020085',
      address_name: 'Rua da Conceição',
      district: 'Centro',
      city: 'Niterói',
      state: 'RJ',
      lat: String(NITEROI.lat),
      lng: String(NITEROI.lon),
    }),
  brasil: () =>
    json({ cep: '24020085', street: 'Rua da Conceição', neighborhood: 'Centro', city: 'Niterói', state: 'RJ' }),
  viacep: () =>
    json({ cep: '24020-085', logradouro: 'Rua da Conceição', bairro: 'Centro', localidade: 'Niterói', uf: 'RJ' }),
  nominatim: () => json([{ lat: String(NITEROI.lat), lon: String(NITEROI.lon), display_name: 'Rua da Conceição' }]),
  locationiq: () => json([{ lat: String(NITEROI.lat), lon: String(NITEROI.lon), display_name: 'Rua da Conceição' }]),
  geoapify: (body) =>
    json({
      sources_to_targets: [
        metres(matrixSize(body)).map((distance, i) => ({ distance, time: distance, source_index: 0, target_index: i })),
      ],
    }),
  openroute: (body) => {
    const { destinations, locations } = JSON.parse(body) as { destinations?: unknown[]; locations: unknown[] }
    // Asked in kilometres, unlike Geoapify.
    return json({
      distances: [metres(destinations?.length ?? locations.length - 1).map((distance) => distance / 1000)],
    })
  },
}

let trouble: Partial<Record<Provider, Answer>> = {}
let server: Awaited<ReturnType<typeof startFakeHttpServer>>
let app: typeof import('app').app
let prisma: PrismaClient
let redis: Redis

const providerOf = (path: string) => path.split(/[/?]/)[1] as Provider
const asked = () => server.requests.map(providerOf)

async function search() {
  const started = Date.now()
  const response = await request(app.server).get('/churches/nearest').query({ cep: '24020085' })
  return {
    status: response.status,
    text: response.text,
    names: (response.body as { nearestChurchesInfo?: { name: string }[] }).nearestChurchesInfo?.map(({ name }) => name),
    ms: Date.now() - started,
  }
}

beforeAll(async () => {
  server = await startFakeHttpServer((path, body) => trouble[providerOf(path)] ?? HEALTHY[providerOf(path)](body))
  for (const [variable, provider] of [
    ['AWESOME_API_URL', 'awesome'],
    ['BRASIL_API_URL', 'brasil'],
    ['VIACEP_API_URL', 'viacep'],
    ['NOMINATIM_API_URL', 'nominatim'],
    ['LOCATION_IQ_API_URL', 'locationiq'],
    ['GEOAPIFY_ROUTE_MATRIX_API_URL', 'geoapify'],
    ['OPENROUTESERVICE_MATRIX_API_URL', 'openroute'],
  ]) {
    vi.stubEnv(variable, `${server.url}/${provider}`)
  }
  // Each case is one failure; the breaker, which remembers them, has its own suites.
  vi.stubEnv('CIRCUIT_BREAKER_ENABLED', 'false')
  ;({ app } = await import('app'))
  ;({ prisma } = await import('@infra/database/prisma/index.js'))
  redis = (await import('@infra/redis/clients/clients.js')).getRedisCache()
  await app.ready()

  await prisma.church.deleteMany()
  for (const [name, lat] of [
    ['Igreja Longe', -22.905],
    ['Igreja Perto', -22.8975],
  ] as const) {
    await prisma.$executeRaw`
      INSERT INTO churches (public_id, name, address, lat, lon, geog, created_at, updated_at)
      VALUES (gen_random_uuid()::text, ${name}, 'Rua', ${lat}, ${NITEROI.lon},
              ST_SetSRID(ST_MakePoint(${NITEROI.lon}, ${lat}), 4326)::geography, now(), now())`
  }
})

beforeEach(async () => {
  trouble = {}
  server.requests.length = 0
  await redis.flushdb()
})

afterAll(async () => {
  await prisma.church.deleteMany()
  await app.close()
  server.stop()
})

const TROUBLES: [string, Answer][] = [
  ['is down (500)', { status: 500, body: '{}' }],
  ['refuses our key (401)', { status: 401, body: '{"error":"Invalid key"}' }],
  ['asks us to slow down (429)', { status: 429, body: '{}' }],
  ['drops the connection', 'reset'],
  ['never answers', 'hang'],
  ['answers an HTML page', { body: '<html><body>Manutenção</body></html>' }],
  ['answers cut-off JSON', { body: '{"cep": "2402' }],
  ['answers nothing', { body: '' }],
  ['answers null', { body: 'null' }],
  ['answers an empty object', { body: '{}' }],
  [
    'answers the right fields with the wrong types',
    { body: '{"cep":1,"city":[],"lat":"abc","lng":{},"distances":"x","sources_to_targets":[[{"distance":"far"}]]}' },
  ],
]

describe('GET /churches/nearest', { timeout: 20_000 }, () => {
  it('asks one address provider and one route provider when all is well, nearest church first', async () => {
    expect(await search()).toMatchObject({ status: 200, names: ['Igreja Perto', 'Igreja Longe'] })
    expect(asked()).toEqual(['awesome', 'geoapify'])
  })

  it.each(TROUBLES)('still answers when the first address provider %s', async (_, answer) => {
    trouble = { awesome: answer }

    expect(await search()).toMatchObject({ status: 200, names: ['Igreja Perto', 'Igreja Longe'] })
    expect(asked().length).toBeGreaterThan(2)
  })

  it.each(TROUBLES)('still answers when the first route provider %s', async (_, answer) => {
    trouble = { geoapify: answer }

    expect(await search()).toMatchObject({ status: 200, names: ['Igreja Perto', 'Igreja Longe'] })
    expect(asked()).toContain('openroute')
  })

  it.each([
    ['down', { status: 500, body: '{}' }],
    ['silent', 'hang'],
  ] as [string, Answer][])(
    'says 503, never "no church nearby", when both route providers are %s',
    async (_, answer) => {
      trouble = { geoapify: answer, openroute: answer }

      expect((await search()).status).toBe(503)
    },
  )

  it('says 404 for a CEP nobody knows', async () => {
    const unknown = { status: 404, body: '{}' }
    trouble = { awesome: unknown, brasil: unknown, viacep: { body: '{"erro": true}' } }

    expect((await search()).status).toBe(404)
  })

  it('gives up within its 8 seconds when nobody answers, without details', async () => {
    for (const provider of Object.keys(HEALTHY) as Provider[]) trouble[provider] = 'hang'

    const { status, text, ms } = await search()

    expect([503, 504]).toContain(status)
    expect(ms).toBeLessThan(9_000)
    expect(text).not.toMatch(/127\.0\.0\.1|token|key=|stack|axios/i)
  })

  it('does not remember an outage: the next search works', async () => {
    for (const provider of Object.keys(HEALTHY) as Provider[]) trouble[provider] = { status: 500, body: '{}' }
    expect((await search()).status).toBe(503)

    trouble = {}

    expect((await search()).status).toBe(200)
  })
})
