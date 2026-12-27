/**
 * Integration — the API while Redis or Postgres is gone, or accepts connections and
 * never answers. Both are the real services, behind proxies that can be cut.
 */
import request from 'supertest'
import type { PrismaClient } from '@prisma/client'
import { hash } from 'bcryptjs'
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { startCuttableProxy } from './testing/cuttable-proxy'

type Proxy = Awaited<ReturnType<typeof startCuttableProxy>>
let redis: Proxy
let database: Proxy
let app: typeof import('app').app
let prisma: typeof import('@infra/database/prisma/index.js').prisma

/** The application reads its addresses when first imported, so it is imported after the proxies exist. */
async function startAppBehindProxies(): Promise<void> {
  const url = new URL(process.env.DATABASE_URL as string)
  redis = await startCuttableProxy({ host: process.env.REDIS_HOST as string, port: Number(process.env.REDIS_PORT) })
  database = await startCuttableProxy({ host: url.hostname, port: Number(url.port || 5432) })
  url.host = `127.0.0.1:${database.port}`
  vi.stubEnv('REDIS_HOST', '127.0.0.1')
  vi.stubEnv('REDIS_PORT', String(redis.port))
  vi.stubEnv('DATABASE_URL', url.href)
  vi.stubEnv('DATABASE_URL_LOCAL', url.href)
  // 10 s in production; what is tested is that a limit exists.
  vi.stubEnv('DB_CONNECTION_TIMEOUT', '2000')
  vi.stubEnv('DB_QUERY_TIMEOUT', '2000')
  ;({ app } = await import('app'))
  ;({ prisma } = await import('@infra/database/prisma/index.js'))
  await app.ready()
}

/** So the outage hits connections already open, which no connection timeout protects. */
const openConnections = () => Promise.all(Array.from({ length: 5 }, () => prisma.$executeRaw`SELECT pg_sleep(0.1)`))

/** Both limits, one after the other, and some slack. */
const PATIENCE_MS = 6_000
const clientIp = () => `198.51.100.${randomInt(1, 255)}`

async function timed(call: request.Test) {
  const started = Date.now()
  const response = await call.set('x-forwarded-for', clientIp()).timeout(PATIENCE_MS + 5_000)
  return { status: response.status, body: response.body as unknown, text: response.text, ms: Date.now() - started }
}

const submitForm = (email = `f${randomUUID().slice(0, 8)}@example.com`) =>
  timed(
    request(app.server)
      .post('/forms/submit-form')
      .send({ name: 'Maria', lastName: 'Souza', email, decisaoPorCristo: false, marketingOptIn: true }),
  )
const login = (password: string) =>
  timed(request(app.server).post('/auth/sessions').send({ login: 'maria@example.com', password }))
const empty = () =>
  prisma.$transaction([
    prisma.outboxEvent.deleteMany(),
    prisma.formSubmission.deleteMany(),
    prisma.authenticationAudit.deleteMany(),
    prisma.user.deleteMany(),
  ])

beforeAll(async () => {
  await startAppBehindProxies()
  await empty()
  await prisma.user.create({
    data: {
      name: 'Maria',
      username: 'maria',
      email: 'maria@example.com',
      cpf: '52998224725',
      passwordHash: await hash('Correct-horse-1', 4),
    },
  })
})

afterEach(async () => {
  redis.restore()
  database.restore()
  await vi.waitFor(async () => expect((await timed(request(app.server).get('/health'))).status).toBe(200), {
    timeout: 15_000,
    interval: 250,
  })
})

afterAll(async () => {
  await empty()
  await app.close()
  redis.stop()
  database.stop()
})

describe.each([
  ['is gone', () => redis.cut()],
  ['accepts connections and never answers', () => redis.freeze()],
])('while Redis %s', { timeout: 60_000 }, (_, breakRedis) => {
  it('a form is accepted at once, and its signup waits in Postgres', async () => {
    breakRedis()

    const { status, ms } = await submitForm('kept@example.com')

    expect(status).toBe(201)
    expect(ms).toBeLessThan(3_000)
    const form = await prisma.formSubmission.findUniqueOrThrow({
      where: { email: 'kept@example.com' },
      include: { marketingConsents: true },
    })
    expect(form.marketingConsents).toMatchObject([{ status: 'PENDING', email: 'kept@example.com' }])
    await prisma.formSubmission.delete({ where: { id: form.id } })
  })

  it('people still sign in, and a wrong password is still refused', async () => {
    breakRedis()

    expect((await login('Correct-horse-1')).status).toBe(200)
    expect((await login('wrong-password-1')).status).toBe(401)
  })
})

describe.each([
  ['is gone', () => database.cut()],
  ['accepts connections and never answers', () => database.freeze()],
])('while Postgres %s', { timeout: 90_000 }, (_, breakDatabase) => {
  it('says so without details, in bounded time, and works again by itself', async () => {
    await openConnections()
    breakDatabase()

    const answers = await Promise.all([submitForm('retry@example.com'), login('Correct-horse-1')])

    for (const { status, text, ms } of answers) {
      expect([500, 503]).toContain(status)
      expect(text).not.toMatch(/prisma|postgres|127\.0\.0\.1|ECONN|stack|select/i)
      expect(ms).toBeLessThan(PATIENCE_MS)
    }

    database.restore()
    await vi.waitFor(async () => expect((await submitForm('retry@example.com')).status).toBe(201), {
      timeout: 15_000,
      interval: 500,
    })
    expect(await prisma.formSubmission.count({ where: { email: 'retry@example.com' } })).toBe(1)
    await prisma.formSubmission.deleteMany({ where: { email: 'retry@example.com' } })
  })

  it('the health check reports it, so the outage is visible', async () => {
    await openConnections()
    breakDatabase()

    await vi.waitFor(async () => expect((await timed(request(app.server).get('/health'))).status).toBe(503), {
      timeout: 25_000,
      interval: 500,
    })
  })
})
