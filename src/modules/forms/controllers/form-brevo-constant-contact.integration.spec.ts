/**
 * Integration — Complete Dual-Channel Form Submission -> Brevo (user) + Cloudflare Worker (staff) -> Constant Contact:
 *   POST /forms/submit-form (Fastify)
 *   -> Postgres (FormSubmission + OutboxEvent + MarketingConsent)
 *   -> OutboxDispatchQueue -> OutboxDispatchWorker (automatic) -> OutboxProcessor
 *   -> MailQueue -> MailWorker -> Dual-Channel Router:
 *        - user  -> BrevoMailSender -> local HTTP /v3/smtp/email
 *        - staff -> CloudflareWorkerMailSender -> local HTTP /send (X-Notify-Secret)
 *   -> MarketingSignupWorker -> ConstantContactClient -> local HTTP /oauth2/default/v1/token + /v3/contacts/sign_up_form
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomBytes } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import type { Worker } from 'bullmq'

interface CapturedBrevoRequest {
  url: string
  method: string
  apiKey: string | undefined
  body: {
    sender: { name: string; email: string }
    replyTo?: { email: string }
    to: Array<{ email: string }>
    subject: string
    htmlContent: string
    textContent: string
  }
}

interface CapturedCloudflareRequest {
  url: string
  method: string
  notifySecret: string | undefined
  body: {
    replyTo?: string
    subject: string
    html: string
    text: string
  }
}

interface CapturedCtctRequest {
  path: string
  method: string
  authorization: string | undefined
  body: string
}

const mocks = vi.hoisted(() => ({
  brevoBaseUrl: 'http://127.0.0.1:1',
  cloudflareNotifyUrl: 'http://127.0.0.1:1/send',
  brevoCalls: [] as CapturedBrevoRequest[],
  cloudflareCalls: [] as CapturedCloudflareRequest[],
  ctctCalls: [] as CapturedCtctRequest[],
}))

vi.mock('@infra/mail/factories/make-send-email.service', () => ({
  makeSendEmailUseCase: () => {
    const brevoSender = new BrevoMailSender({
      apiKey: 'it-full-flow-brevo-key',
      senderEmail: 'equipe@apologetia.com.br',
      senderName: 'ApologetIA',
      replyToEmail: 'equipe@apologetia.com.br',
      apiBaseUrl: mocks.brevoBaseUrl,
      timeoutMs: 5_000,
      circuitBreaker: {
        enabled: false,
        failureThreshold: 0.5,
        samplingWindowMs: 60_000,
        minThroughput: 2,
        halfOpenAfterMs: 30_000,
      },
    })
    const cloudflareSender = new CloudflareWorkerMailSender({
      endpointUrl: mocks.cloudflareNotifyUrl,
      secret: 'it-full-flow-cf-secret',
      senderEmail: 'equipe@apologetia.com.br',
      timeoutMs: 5_000,
    })

    return new SendEmailUseCase({
      send(req) {
        return req.channel === 'cloudflare-worker' ? cloudflareSender.send(req) : brevoSender.send(req)
      },
    })
  },
}))

import { app } from 'app'
import { env } from '@config/env/index'
import { prisma } from '@infra/database/prisma'
import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { BrevoMailSender } from '@infra/mail/brevo-mail-sender'
import { CloudflareWorkerMailSender } from '@infra/mail/cloudflare-worker-mail-sender'
import { SendEmailUseCase } from '@infra/mail/services/send-email.service'
import { getMailQueue } from '@infra/mail/queue/mail-queue'
import { startMailWorker } from '@infra/mail/workers/mail-worker'
import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'
import { OutboxDispatchStrategyRegistry } from '@infra/outbox/jobs/outbox-dispatch-strategy-registry'
import { OutboxProcessor } from '@infra/outbox/jobs/outbox-processor'
import { closeOutboxDispatchQueue, getOutboxDispatchQueue } from '@infra/outbox/queue/outbox-dispatch-queue'
import { startOutboxDispatchWorker } from '@infra/outbox/workers/outbox-dispatch-worker'
import { PrismaOutboxRepository } from '@infra/outbox/repositories/prisma-outbox-event.repository'
import { closeAllRedisConnections, getRedisCache } from '@infra/redis/clients/clients'
import { FormSubmissionDispatchStrategy } from '@modules/forms/strategies/form-submission-dispatch.strategy'
import {
  makeMarketingSignupRuntime,
  type MarketingSignupRuntime,
} from '@modules/marketing/factories/make-marketing-signup-runtime'
import {
  applyMarketingQueueLimits,
  closeMarketingSignupQueue,
  getMarketingSignupQueue,
  holdMarketingQueue,
  unholdMarketingQueue,
} from '@modules/marketing/jobs/marketing-signup-queue'
import { startMarketingSignupWorker } from '@modules/marketing/jobs/marketing-signup-worker'

const STAFF_EMAIL = 'equipe@apologetia.com.br'
const TEST_EMAILS = ['billy1ralf@gmail.com', 'bibliosilvania@gmail.com', 'pedroaamaro45@gmail.com']
const CTCT_LIST = process.env.CTCT_LIST_ID ?? '00000000-0000-4000-8000-000000000001'
const TOKEN_PATH = '/oauth2/default/v1/token'
const SIGN_UP_PATH = '/v3/contacts/sign_up_form'

let brevoServer: http.Server
let cloudflareServer: http.Server
let ctctServer: http.Server
let dispatchWorker: ReturnType<typeof startOutboxDispatchWorker>
let mailWorker: ReturnType<typeof startMailWorker>
let marketingRuntime: MarketingSignupRuntime
let marketingWorker: Worker
const envSnapshot = {
  FORMS_NOTIFICATION_EMAILS_ENABLED: env.FORMS_NOTIFICATION_EMAILS_ENABLED,
  CTCT_API_BASE_URL: env.CTCT_API_BASE_URL,
  CTCT_AUTH_TOKEN_URL: env.CTCT_AUTH_TOKEN_URL,
  MARKETING_SIGNUP_MAX_PER_SECOND: env.MARKETING_SIGNUP_MAX_PER_SECOND,
}

function startMockBrevoServer(): Promise<http.Server> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as CapturedBrevoRequest['body']
        mocks.brevoCalls.push({
          url: req.url ?? '',
          method: req.method ?? '',
          apiKey: typeof req.headers['api-key'] === 'string' ? req.headers['api-key'] : undefined,
          body,
        })
        res.writeHead(201, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ messageId: `<brevo-full-${mocks.brevoCalls.length}@smtp-relay.mailin.fr>` }))
      })
    })
    srv.listen(0, '127.0.0.1', () => resolve(srv))
  })
}

function startMockCloudflareServer(): Promise<http.Server> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as CapturedCloudflareRequest['body']
        mocks.cloudflareCalls.push({
          url: req.url ?? '',
          method: req.method ?? '',
          notifySecret: typeof req.headers['x-notify-secret'] === 'string' ? req.headers['x-notify-secret'] : undefined,
          body,
        })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({ success: true, messageId: `<cf-full-${mocks.cloudflareCalls.length}@apologetia.com.br>` }),
        )
      })
    })
    srv.listen(0, '127.0.0.1', () => resolve(srv))
  })
}

function startMockCtctServer(): Promise<http.Server> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        const path = req.url ?? ''
        mocks.ctctCalls.push({
          path,
          method: req.method ?? '',
          authorization: typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
          body,
        })

        if (path === TOKEN_PATH) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ access_token: 'ctct-access-token', expires_in: 86_400 }))
          return
        }
        if (path === `/v3/contact_lists/${CTCT_LIST}`) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ list_id: CTCT_LIST, name: 'ApologetIA' }))
          return
        }
        if (path.startsWith('/v3/contact_lists?')) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ lists: [{ list_id: CTCT_LIST }] }))
          return
        }
        if (path.startsWith('/v3/contacts?')) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ contacts: [] }))
          return
        }
        if (path === SIGN_UP_PATH) {
          res.writeHead(201, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ contact_id: `ctct-${mocks.ctctCalls.length}`, action: 'created' }))
          return
        }
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify([{ error_key: 'not_found' }]))
      })
    })
    srv.listen(0, '127.0.0.1', () => resolve(srv))
  })
}

async function cleanup() {
  await prisma.marketingConsent.deleteMany()
  await prisma.formSubmission.deleteMany({ where: { email: { in: TEST_EMAILS } } })
  await prisma.outboxEvent.deleteMany()
  await prisma.mailChannelControl.deleteMany()
  await prisma.emailSuppression.deleteMany()
  await prisma.marketingQueueControl.deleteMany()
  await prisma.constantContactCredential.deleteMany()
  await getOutboxDispatchQueue().obliterate({ force: true })
  await getMailQueue().obliterate({ force: true })
  await getMarketingSignupQueue().obliterate({ force: true })
  await getRedisCache().del(`ctct:requests:${new Date().toISOString().slice(0, 10)}`)
  await unholdMarketingQueue()
}

beforeAll(async () => {
  brevoServer = await startMockBrevoServer()
  cloudflareServer = await startMockCloudflareServer()
  ctctServer = await startMockCtctServer()

  mocks.brevoBaseUrl = `http://127.0.0.1:${(brevoServer.address() as AddressInfo).port}`
  mocks.cloudflareNotifyUrl = `http://127.0.0.1:${(cloudflareServer.address() as AddressInfo).port}/send`
  const ctctBase = `http://127.0.0.1:${(ctctServer.address() as AddressInfo).port}`

  ;(env as { FORMS_NOTIFICATION_EMAILS_ENABLED: boolean }).FORMS_NOTIFICATION_EMAILS_ENABLED = true
  env.CTCT_API_BASE_URL = ctctBase
  env.CTCT_AUTH_TOKEN_URL = `${ctctBase}${TOKEN_PATH}`
  env.MARKETING_SIGNUP_MAX_PER_SECOND = 20

  await app.ready()

  const outboxRepo = new PrismaOutboxRepository(
    new DatabaseContext(),
    new PrismaErrorMapper({}),
    new PrismaErrorMapper({}),
  )
  const registry = new OutboxDispatchStrategyRegistry([
    [OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED, new FormSubmissionDispatchStrategy(STAFF_EMAIL)],
  ])
  const processor = new OutboxProcessor(outboxRepo, registry)
  dispatchWorker = startOutboxDispatchWorker(processor)
  mailWorker = startMailWorker(outboxRepo)
  await Promise.all([dispatchWorker.waitUntilReady(), mailWorker.waitUntilReady()])

  await applyMarketingQueueLimits()
  marketingRuntime = makeMarketingSignupRuntime({
    state: 'enabled',
    config: {
      clientId: 'it-ctct-client',
      clientSecret: 'it-ctct-secret',
      refreshTokenSeed: 'it-ctct-refresh',
      listId: CTCT_LIST,
      encryptionKey: randomBytes(32),
    },
  })
  marketingWorker = startMarketingSignupWorker({
    useCase: marketingRuntime.useCase,
    hold: holdMarketingQueue,
    refill: () => marketingRuntime.queue.ringDue(),
  })
})

beforeEach(async () => {
  mocks.brevoCalls = []
  mocks.cloudflareCalls = []
  mocks.ctctCalls = []
  await cleanup()
})

afterEach(async () => {
  await cleanup()
})

afterAll(async () => {
  ;(env as { FORMS_NOTIFICATION_EMAILS_ENABLED: boolean }).FORMS_NOTIFICATION_EMAILS_ENABLED =
    envSnapshot.FORMS_NOTIFICATION_EMAILS_ENABLED
  env.CTCT_API_BASE_URL = envSnapshot.CTCT_API_BASE_URL
  env.CTCT_AUTH_TOKEN_URL = envSnapshot.CTCT_AUTH_TOKEN_URL
  env.MARKETING_SIGNUP_MAX_PER_SECOND = envSnapshot.MARKETING_SIGNUP_MAX_PER_SECOND

  marketingRuntime.stop()
  await marketingWorker.close()
  await dispatchWorker.close()
  await mailWorker.close()
  await closeOutboxDispatchQueue()
  await getMailQueue().obliterate({ force: true })
  await getMailQueue().close()
  await getMarketingSignupQueue().obliterate({ force: true })
  await closeMarketingSignupQueue()
  await new Promise<void>((resolve) => brevoServer.close(() => resolve()))
  await new Promise<void>((resolve) => cloudflareServer.close(() => resolve()))
  await new Promise<void>((resolve) => ctctServer.close(() => resolve()))
  await closeAllRedisConnections()
  await app.close()
  await prisma.$disconnect()
})

describe('Full flow integration: Form Submission -> Brevo (user) + Cloudflare Worker (staff) -> Constant Contact', () => {
  it('automatically dispatches user welcomes via Brevo, staff alerts via Cloudflare Worker (0 Brevo credits), and syncs opted-in contacts to Constant Contact', async () => {
    // 1. Decision for Christ + LGPD consent + marketing opt-in
    const res1 = await request(app.server).post('/forms/submit-form').set('x-forwarded-for', '198.51.100.81').send({
      name: 'Billy',
      lastName: 'Ralf',
      email: 'billy1ralf@gmail.com',
      phone: '21987654321',
      decisaoPorCristo: true,
      religiousDataConsent: true,
      location: 'Niterói, RJ',
      marketingOptIn: true,
    })
    expect(res1.statusCode).toBe(201)

    // 2. Standard contact + marketing opt-in
    const res2 = await request(app.server).post('/forms/submit-form').set('x-forwarded-for', '198.51.100.82').send({
      name: 'Silvania',
      lastName: 'Biblio',
      email: 'bibliosilvania@gmail.com',
      decisaoPorCristo: false,
      marketingOptIn: true,
    })
    expect(res2.statusCode).toBe(201)

    // 3. Standard contact WITHOUT marketing opt-in (LGPD: must NOT touch Constant Contact)
    const res3 = await request(app.server).post('/forms/submit-form').set('x-forwarded-for', '198.51.100.83').send({
      name: 'Pedro',
      lastName: 'Amaro',
      email: 'pedroaamaro45@gmail.com',
      decisaoPorCristo: false,
      marketingOptIn: false,
    })
    expect(res3.statusCode).toBe(201)

    // OutboxDispatchWorker runs automatically from POST (no manual processor call needed!).
    await marketingRuntime.queue.sweep()

    await vi.waitFor(
      async () => {
        // Dual-Channel FinOps: 3 user welcomes via Brevo + 3 staff alerts via Cloudflare Worker
        expect(mocks.brevoCalls).toHaveLength(3)
        expect(mocks.cloudflareCalls).toHaveLength(3)
        expect(await prisma.outboxEvent.count()).toBe(0)

        const succeededConsents = await prisma.marketingConsent.findMany({
          where: { email: { in: TEST_EMAILS }, status: 'SUCCEEDED' },
        })
        expect(succeededConsents).toHaveLength(2)
      },
      { timeout: 15_000, interval: 50 },
    )

    // Verify Brevo ONLY received visitor welcome emails (never STAFF_EMAIL)
    expect(mocks.brevoCalls.map((c) => c.body.to[0].email).sort()).toEqual([...TEST_EMAILS].sort())
    for (const call of mocks.brevoCalls) {
      expect(call.method).toBe('POST')
      expect(call.url).toBe('/v3/smtp/email')
      expect(call.apiKey).toBe('it-full-flow-brevo-key')
      expect(call.body.sender).toEqual({ name: 'ApologetIA', email: 'equipe@apologetia.com.br' })
      expect(call.body.replyTo).toEqual({ email: 'equipe@apologetia.com.br' })
      expect(call.body.subject).not.toMatch(/[\r\n]/)
    }

    const billyWelcome = mocks.brevoCalls.find((c) => c.body.to[0].email === 'billy1ralf@gmail.com')
    expect(billyWelcome?.body.htmlContent).toContain('Olá, Billy!')
    expect(billyWelcome?.body.htmlContent).toContain('sua decisão por Jesus')

    const silvaniaWelcome = mocks.brevoCalls.find((c) => c.body.to[0].email === 'bibliosilvania@gmail.com')
    expect(silvaniaWelcome?.body.htmlContent).toContain('Olá, Silvania!')
    expect(silvaniaWelcome?.body.htmlContent).not.toContain('sua decisão por Jesus')

    const pedroWelcome = mocks.brevoCalls.find((c) => c.body.to[0].email === 'pedroaamaro45@gmail.com')
    expect(pedroWelcome?.body.htmlContent).toContain('Olá, Pedro!')

    // Verify Cloudflare Worker received all 3 staff alerts with X-Notify-Secret, unique subjects, and visitor Reply-To
    for (const call of mocks.cloudflareCalls) {
      expect(call.method).toBe('POST')
      expect(call.url).toBe('/send')
      expect(call.notifySecret).toBe('it-full-flow-cf-secret')
    }
    expect(new Set(mocks.cloudflareCalls.map((c) => c.body.subject)).size).toBe(3)
    expect(mocks.cloudflareCalls.map((c) => c.body.replyTo).sort()).toEqual([...TEST_EMAILS].sort())
    expect(mocks.cloudflareCalls.some((c) => /^\[Decisão\] Billy Ralf — #[0-9A-F]{6}$/.test(c.body.subject))).toBe(true)
    expect(mocks.cloudflareCalls.some((c) => /^\[Contato\] Silvania Biblio — #[0-9A-F]{6}$/.test(c.body.subject))).toBe(
      true,
    )
    expect(mocks.cloudflareCalls.some((c) => /^\[Contato\] Pedro Amaro — #[0-9A-F]{6}$/.test(c.body.subject))).toBe(
      true,
    )

    // Verify Constant Contact received ONLY the 2 opted-in visitors, NEVER pedroaamaro45@gmail.com
    const ctctSignups = mocks.ctctCalls
      .filter((c) => c.path === SIGN_UP_PATH)
      .map((c) => JSON.parse(c.body) as { email_address: string; list_memberships: string[] })

    expect(ctctSignups).toHaveLength(2)
    expect(ctctSignups.map((s) => s.email_address).sort()).toEqual(['bibliosilvania@gmail.com', 'billy1ralf@gmail.com'])
    for (const signup of ctctSignups) {
      expect(signup.list_memberships).toEqual([CTCT_LIST])
    }

    const pedroConsent = await prisma.marketingConsent.findFirst({ where: { email: 'pedroaamaro45@gmail.com' } })
    expect(pedroConsent).toBeNull()
  })
})
