/**
 * End to end, against a FAKE Constant Contact on loopback: the real route, Postgres,
 * Redis, BullMQ workers, token manager, encrypted store and HTTP clients. The fake
 * answers the way the real API was seen to answer (docs/constant-contact.md).
 *
 * Waits of minutes or hours are not slept: `fastForward` moves the stored dates
 * back, which is the same thing as seen from Postgres's clock.
 *
 * No request ever leaves the machine; the live check is a separate, opt-in suite.
 */
import request from 'supertest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Worker } from 'bullmq'
import { app } from 'app'
import { env } from '@config/env/index'
import { err } from '@common/utils/result'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { prisma } from '@infra/database/prisma'
import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { RedisRateLimiter } from '@infra/rate-limiter/redis-rate-limiter'
import { getRedisCache } from '@infra/redis/clients/clients'
import {
  makeMarketingSignupRuntime,
  type MarketingSignupRuntime,
} from '@modules/marketing/factories/make-marketing-signup-runtime'
import { startMarketingSignupWorker } from '@modules/marketing/jobs/marketing-signup-worker'
import {
  applyMarketingQueueLimits,
  closeMarketingSignupQueue,
  getMarketingSignupQueue,
  holdMarketingQueue,
  ringMarketingWorker,
  unholdMarketingQueue,
} from '@modules/marketing/jobs/marketing-signup-queue'
import { PrismaMarketingConsentRepository } from '@modules/marketing/repositories/prisma-marketing-consent.repository'

const LIST = process.env.CTCT_LIST_ID as string
const TOKEN_PATH = '/oauth2/default/v1/token'
const SIGN_UP_PATH = '/v3/contacts/sign_up_form'
const MINUTE = 60_000
const HOUR = 60 * MINUTE

interface Contact {
  permission: string
  optedOutAt?: string
  lists: string[]
}
interface Reply {
  status: number
  data?: unknown
  headers?: Record<string, string>
}

class FakeConstantContact {
  readonly requests: { path: string; authorization?: string; body: string }[] = []
  readonly contacts = new Map<string, Contact>()
  /** Decides the answer to a request; `undefined` = behave normally, `'hang'` = never answer. */
  trouble: (path: string) => Reply | 'hang' | undefined = () => undefined
  mostAtOnce = 0
  private inProgress = 0
  private readonly server: Server = createServer((req, res) => {
    this.inProgress += 1
    this.mostAtOnce = Math.max(this.mostAtOnce, this.inProgress)
    let body = ''
    req.on('data', (chunk: Buffer) => (body += chunk.toString()))
    req.on('end', () => {
      const path = req.url ?? ''
      this.requests.push({ path, authorization: req.headers.authorization, body })
      const reply = this.trouble(path) ?? this.answer(path, body)
      if (reply === 'hang') return
      this.inProgress -= 1
      res.writeHead(reply.status, { 'Content-Type': 'application/json', ...reply.headers })
      res.end(JSON.stringify(reply.data ?? {}))
    })
  })

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise((resolve) => this.server.close(resolve))
  }

  reset(): void {
    this.requests.length = 0
    this.contacts.clear()
    this.trouble = () => undefined
    this.mostAtOnce = 0
    this.inProgress = 0
  }

  signUpsFor(email: string) {
    return this.requests.filter((r) => r.path === SIGN_UP_PATH && r.body.includes(email))
  }

  private answer(path: string, body: string): Reply {
    if (path === TOKEN_PATH) return { status: 200, data: { access_token: 'fake-access', expires_in: 86_400 } }
    if (path === `/v3/contact_lists/${LIST}`) return { status: 200, data: { list_id: LIST, name: 'ApologetIA' } }
    if (path.startsWith('/v3/contact_lists?')) return { status: 200, data: { lists: [{ list_id: LIST }] } }
    if (path === SIGN_UP_PATH) return this.signUp(JSON.parse(body) as { email_address: string })
    if (path.startsWith('/v3/contacts?')) return this.lookUp(path)
    return { status: 404, data: [{ error_key: 'not_found' }] }
  }

  private signUp({ email_address }: { email_address: string }): Reply {
    const known = this.contacts.get(email_address)
    const permission = known?.permission === 'unsubscribed' ? 'pending_confirmation' : 'explicit'
    this.contacts.set(email_address, { permission, lists: [LIST] })
    return known ? { status: 200, data: { action: 'updated' } } : { status: 201, data: { action: 'created' } }
  }

  private lookUp(path: string): Reply {
    const contact = this.contacts.get(new URL(path, 'http://x').searchParams.get('email') ?? '')
    if (!contact) return { status: 200, data: { contacts: [] } }
    const email_address = { permission_to_send: contact.permission, opt_out_date: contact.optedOutAt }
    return { status: 200, data: { contacts: [{ email_address, list_memberships: contact.lists }] } }
  }
}

const provider = new FakeConstantContact()
const encryptionKey = randomBytes(32)
const envBefore = { ...env }
const consents = new PrismaMarketingConsentRepository(new DatabaseContext())
let running: { worker: Worker; runtime: MarketingSignupRuntime }[] = []

function startWorker() {
  const runtime = makeMarketingSignupRuntime({
    state: 'enabled',
    config: {
      clientId: 'fake-client',
      clientSecret: 'fake-secret',
      refreshTokenSeed: 'fake-refresh-seed',
      listId: LIST,
      encryptionKey,
    },
  })
  const worker = startMarketingSignupWorker({
    useCase: runtime.useCase,
    hold: holdMarketingQueue,
    refill: () => runtime.queue.ringDue(),
  })
  running.push({ worker, runtime })
  return runtime
}

async function stopWorkers() {
  running.forEach(({ runtime }) => {
    runtime.stop()
  })
  await Promise.all(running.map(({ worker }) => worker.close()))
  running = []
}

/** Lets time pass for everything stored, and restarts the workers, which remember a pause for up to 30 s. */
async function fastForward(ms: number, workers = 1) {
  await stopWorkers()
  await prisma.$executeRaw`
    UPDATE marketing_consents SET
      consented_at = consented_at - ${ms} * interval '1 millisecond',
      next_attempt_at = next_attempt_at - ${ms} * interval '1 millisecond',
      lease_until = lease_until - ${ms} * interval '1 millisecond'`
  await prisma.$executeRaw`
    UPDATE marketing_queue_control SET paused_until = paused_until - ${ms} * interval '1 millisecond'`
  await unholdMarketingQueue()
  for (let i = 0; i < workers; i++) startWorker()
}

const sweep = () => running[0].runtime.queue.sweep()
const email = () => `ctct-e2e-${randomUUID().slice(0, 8)}@example.com`
const signupOf = (address: string) =>
  prisma.marketingConsent.findFirstOrThrow({ where: { email: address }, orderBy: { id: 'desc' } })

function submit(address: string, marketingOptIn: unknown = true) {
  return request(app.server)
    .post('/forms/submit-form')
    .set('x-forwarded-for', `203.0.113.${randomInt(1, 255)}`)
    .send({ name: 'Maria', lastName: 'Souza', email: address, decisaoPorCristo: false, marketingOptIn })
}

async function waitForSignup(address: string, expected: object) {
  await vi.waitFor(async () => expect(await signupOf(address)).toMatchObject(expected), {
    timeout: 15_000,
    interval: 50,
  })
}

beforeAll(async () => {
  const base = await provider.start()
  env.CTCT_API_BASE_URL = base
  env.CTCT_AUTH_TOKEN_URL = `${base}${TOKEN_PATH}`
  await app.ready()
})

const emptyMarketingTables = () =>
  prisma.$transaction([
    prisma.marketingConsent.deleteMany(),
    prisma.marketingQueueControl.deleteMany(),
    prisma.constantContactCredential.deleteMany(),
  ])

beforeEach(async () => {
  provider.reset()
  await emptyMarketingTables()
  await getRedisCache().del(`ctct:requests:${new Date().toISOString().slice(0, 10)}`)
  await getMarketingSignupQueue().obliterate({ force: true })
  await unholdMarketingQueue()
  env.MARKETING_SIGNUP_MAX_PER_SECOND = 20
  await applyMarketingQueueLimits()
})

afterEach(async () => {
  await stopWorkers()
  vi.restoreAllMocks()
})

afterAll(async () => {
  Object.assign(env, envBefore)
  await emptyMarketingTables()
  await prisma.formSubmission.deleteMany({
    where: { OR: [{ email: { startsWith: 'ctct-e2e-' } }, { email: { startsWith: 'storm-' } }] },
  })
  await getMarketingSignupQueue().obliterate({ force: true })
  await closeMarketingSignupQueue()
  await app.close()
  await provider.stop()
})

describe('from the form to the list', { timeout: 30_000 }, () => {
  it('signs up someone who opted in: one call, only the allowed fields, tokens stored encrypted', async () => {
    startWorker()
    const address = email()

    expect((await submit(address)).status).toBe(201)

    await waitForSignup(address, { status: 'SUCCEEDED', attempts: 1, lastReason: 'created', lastHttpStatus: 201 })
    const [signUp, ...others] = provider.signUpsFor(address)
    expect(others).toEqual([])
    expect(signUp.authorization).toBe('Bearer fake-access')
    expect(JSON.parse(signUp.body)).toEqual({
      email_address: address,
      first_name: 'Maria',
      last_name: 'Souza',
      list_memberships: [LIST],
    })
    const tokenCalls = provider.requests.filter((r) => r.path === TOKEN_PATH)
    expect(tokenCalls).toEqual([
      {
        path: TOKEN_PATH,
        authorization: `Basic ${Buffer.from('fake-client:fake-secret').toString('base64')}`,
        body: 'grant_type=refresh_token&refresh_token=fake-refresh-seed',
      },
    ])
    expect(JSON.stringify(await prisma.constantContactCredential.findMany())).not.toMatch(/fake-(refresh|access)/)
  })

  it('asks Constant Contact nothing about someone who did not opt in', async () => {
    startWorker()
    const address = email()

    expect((await submit(address, 'true')).status).toBe(201)

    expect(await prisma.marketingConsent.count({ where: { email: address } })).toBe(0)
    expect(provider.requests).toEqual([])
  })

  it('answers the form at once while Constant Contact hangs', async () => {
    provider.trouble = (path) => (path === SIGN_UP_PATH ? 'hang' : undefined)
    startWorker()
    const first = email()
    await submit(first)
    await vi.waitFor(() => expect(provider.signUpsFor(first)).toHaveLength(1), { timeout: 15_000, interval: 50 })

    const started = Date.now()
    expect((await submit(email())).status).toBe(201)
    expect(Date.now() - started).toBeLessThan(2_000)
    await provider.stop()
    env.CTCT_API_BASE_URL = await provider.start()
    env.CTCT_AUTH_TOKEN_URL = `${env.CTCT_API_BASE_URL}${TOKEN_PATH}`
  })

  it('delivers the opt-in of someone who had already sent the form', async () => {
    startWorker()
    const address = email()
    await submit(address, false)

    expect((await submit(address)).status).toBe(409)

    await waitForSignup(address, { status: 'SUCCEEDED' })
    expect(provider.signUpsFor(address)).toHaveLength(1)
  })

  it('leaves alone someone who unsubscribed after opting in, and signs up again someone who did before', async () => {
    const [after, before] = [email(), email()]
    await submit(after)
    await submit(before)
    const at = (ms: number) => new Date(Date.now() + ms).toISOString()
    provider.contacts.set(after, { permission: 'unsubscribed', optedOutAt: at(MINUTE), lists: [LIST] })
    provider.contacts.set(before, { permission: 'unsubscribed', optedOutAt: at(-HOUR), lists: [LIST] })
    startWorker()

    await waitForSignup(after, { status: 'SUPERSEDED', lastReason: 'unsubscribed_after_opt_in' })
    await waitForSignup(before, { status: 'SUCCEEDED', lastReason: 'updated' })
    expect(provider.signUpsFor(after)).toEqual([])
    expect(provider.signUpsFor(before)).toHaveLength(1)
  })
})

describe('when things go wrong', { timeout: 30_000 }, () => {
  it('goes back to waiting while Constant Contact is down, and is delivered when it is back', async () => {
    provider.trouble = (path) => (path === SIGN_UP_PATH ? { status: 503 } : undefined)
    startWorker()
    const address = email()
    await submit(address)
    await waitForSignup(address, { status: 'PENDING', attempts: 1, lastReason: 'provider_unavailable' })

    provider.trouble = () => undefined
    await fastForward(MINUTE)
    await sweep()

    await waitForSignup(address, { status: 'SUCCEEDED', attempts: 2 })
  })

  it('stops asking when told to slow down, without spending the try', async () => {
    provider.trouble = (path) =>
      path === SIGN_UP_PATH
        ? { status: 429, headers: { 'Retry-After': '600' }, data: [{ error_key: 'throttled' }] }
        : undefined
    startWorker()
    const [first, second] = [email(), email()]
    await submit(first)
    await waitForSignup(first, { status: 'PENDING', attempts: 0, lastReason: 'throttled' })
    const asked = provider.requests.length

    await submit(second)
    await sweep()
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(provider.requests).toHaveLength(asked)

    provider.trouble = () => undefined
    await fastForward(11 * MINUTE)
    await sweep()
    await waitForSignup(first, { status: 'SUCCEEDED', attempts: 1 })
    await waitForSignup(second, { status: 'SUCCEEDED', attempts: 1 })
  })

  it('gives up at once on an address Constant Contact refuses, and carries on with the next', async () => {
    const [refused, fine] = [email(), email()]
    provider.trouble = (path) =>
      path === SIGN_UP_PATH && provider.signUpsFor(refused).length === 1 && provider.signUpsFor(fine).length === 0
        ? { status: 400, data: [{ error_key: 'contacts.api.validation.error' }] }
        : undefined
    startWorker()

    await submit(refused)
    await waitForSignup(refused, { status: 'DEAD', attempts: 1, lastReason: 'validation_rejected' })
    await submit(fine)
    await waitForSignup(fine, { status: 'SUCCEEDED' })
  })

  it('finishes what a dead worker started, without signing the person up twice', async () => {
    const address = email()
    await submit(address)
    const { publicId } = await signupOf(address)
    // A worker borrowed it, Constant Contact accepted it, and the machine died before saving that.
    await consents.claim(publicId, [0])
    provider.contacts.set(address, { permission: 'explicit', lists: [LIST] })

    startWorker()
    await sweep()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await signupOf(address)).toMatchObject({ status: 'PROCESSING', attempts: 1 })

    await fastForward(2 * MINUTE + 1_000)
    await sweep()
    await waitForSignup(address, { status: 'SUCCEEDED', attempts: 2, lastReason: 'already_on_list' })
    expect(provider.signUpsFor(address)).toEqual([])
  })

  it('survives Redis losing everything: the sweep puts the jobs and the limits back', async () => {
    const queue = getMarketingSignupQueue()
    const address = email()
    await submit(address)
    await vi.waitFor(async () => expect(await queue.getWaitingCount()).toBe(1))
    await queue.obliterate({ force: true })
    expect([await queue.getGlobalConcurrency(), await queue.getGlobalRateLimit()]).toEqual([null, null])

    startWorker()
    await sweep()

    await waitForSignup(address, { status: 'SUCCEEDED' })
    expect(await queue.getGlobalConcurrency()).toBe(1)
    expect(await queue.getGlobalRateLimit()).toEqual({ max: 20, duration: 1_000 })
  })

  it('is rung again after a job that failed because the database did not answer', async () => {
    const claim = vi
      .spyOn(PrismaMarketingConsentRepository.prototype, 'claim')
      .mockResolvedValueOnce(err(new DatabaseQueryError()))
    startWorker()
    const address = email()
    await submit(address)
    await vi.waitFor(() => expect(claim).toHaveBeenCalledTimes(1), { timeout: 5_000 })
    await vi.waitFor(async () => expect(await getMarketingSignupQueue().getActiveCount()).toBe(0))

    await sweep()

    await waitForSignup(address, { status: 'SUCCEEDED', attempts: 1 })
  })

  it('waits, untouched, while sync is off, and is delivered once it is on', async () => {
    const off = makeMarketingSignupRuntime({ state: 'disabled' })
    const worker = startMarketingSignupWorker({
      useCase: off.useCase,
      hold: holdMarketingQueue,
      refill: () => off.queue.ringDue(),
    })
    const address = email()
    await submit(address)
    await vi.waitFor(async () => {
      const { waiting, active, delayed } = await getMarketingSignupQueue().getJobCounts()
      expect([waiting, active, delayed]).toEqual([0, 0, 0])
    })
    await off.queue.sweep()
    await worker.close()
    expect(await signupOf(address)).toMatchObject({ status: 'PENDING', attempts: 0 })
    expect(provider.requests).toEqual([])

    startWorker()
    await sweep()
    await waitForSignup(address, { status: 'SUCCEEDED' })
  })
})

describe('a storm: 500 signups, 4 workers, and Constant Contact down', { timeout: 90_000 }, () => {
  const SIGNUPS = 500
  const WORKERS = 4
  const PER_SECOND = 50

  async function everybodySignsUp(): Promise<string[]> {
    const addresses = Array.from({ length: SIGNUPS }, (_, i) => `storm-${i}-${randomUUID().slice(0, 4)}@example.com`)
    await prisma.formSubmission.createMany({
      data: addresses.map((address) => ({ email: address, name: 'Ana', lastName: 'Lima', decisaoPorCristo: false })),
    })
    const forms = await prisma.formSubmission.findMany({ where: { email: { in: addresses } } })
    const signups = await Promise.all(
      forms.map((form) =>
        consents.create({
          formSubmissionId: form.id,
          email: form.email,
          listId: LIST,
          source: 'forms.submit-form',
          consentTextVersion: 'v1',
        }),
      ),
    )
    await Promise.all(signups.map((signup) => signup.success && ringMarketingWorker(signup.value)))
    return addresses
  }

  it('barely touches Constant Contact while it is down, then delivers everyone once, one at a time', async () => {
    // Only the shared 4 requests/second is lifted, so the test ends within a minute.
    vi.spyOn(RedisRateLimiter.prototype, 'tryConsume').mockResolvedValue(true)
    env.MARKETING_SIGNUP_MAX_PER_SECOND = PER_SECOND
    await applyMarketingQueueLimits()
    provider.trouble = (path) => (path.startsWith('/v3/contacts') ? { status: 503 } : undefined)
    const addresses = await everybodySignsUp()

    for (let i = 0; i < WORKERS; i++) startWorker()
    await new Promise((resolve) => setTimeout(resolve, 5_000))
    await sweep()

    // Five failures in a row paused the queue: 5 lookups, plus the token and the list checks of each worker.
    expect(provider.requests.filter((r) => r.path.startsWith('/v3/contacts'))).toHaveLength(5)
    expect(provider.requests.length).toBeLessThan(20)
    expect(await prisma.marketingConsent.count({ where: { attempts: { gt: 0 } } })).toBe(5)

    provider.trouble = () => undefined
    await fastForward(10 * MINUTE, WORKERS)
    const recoveredAt = Date.now()
    await sweep()
    await vi.waitFor(
      async () => expect(await prisma.marketingConsent.count({ where: { status: 'SUCCEEDED' } })).toBe(SIGNUPS),
      { timeout: 60_000, interval: 200 },
    )

    const seconds = (Date.now() - recoveredAt) / 1000
    expect(seconds).toBeGreaterThan(SIGNUPS / PER_SECOND - 2)
    expect(provider.mostAtOnce).toBe(1)
    const signedUp = provider.requests
      .filter((r) => r.path === SIGN_UP_PATH)
      .map((r) => (JSON.parse(r.body) as { email_address: string }).email_address)
    expect(signedUp.sort()).toEqual([...addresses].sort())
  })
})
