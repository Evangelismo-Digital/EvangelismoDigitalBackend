/**
 * Integration — Unified Dual-Channel End-to-End Suite (Seams 1, 2, and 3):
 *   Uses real Fastify HTTP server, real Postgres (including PostGIS KNN), real Redis,
 *   real OutboxDispatchWorker (automatic from HTTP POST — zero manual sweeps), real MailWorker,
 *   real PrismaMailChannelControlRepository, and real PrismaEmailSuppressionRepository
 *   against isolated loopback HTTP servers for Brevo and Cloudflare Email Worker.
 *
 *   - Seam 1: POST /forms/submit-form -> automatic OutboxDispatchWorker -> MailWorker
 *             -> user welcome on Brevo + staff alert on Cloudflare Worker + HTTP 402 quota isolation.
 *   - Seam 2: GET /churches/nearest (real PostGIS KNN) + POST /churches/search-leads
 *             -> automatic OutboxDispatchWorker -> MailWorker -> Cloudflare Worker (0 Brevo calls)
 *             + automatic BullMQ retry on transient HTTP 503.
 *   - Seam 3: POST /webhooks/brevo (hard_bounce) -> email_suppressions
 *             -> POST /forms/submit-form -> 0 Brevo calls for suppressed user, staff still delivered via Cloudflare.
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

interface CapturedBrevo {
  url: string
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

interface CapturedCloudflare {
  url: string
  notifySecret: string | undefined
  body: {
    replyTo?: string
    subject: string
    html: string
    text: string
  }
}

const state = vi.hoisted(() => ({
  brevoBaseUrl: 'http://127.0.0.1:1',
  cloudflareUrl: 'http://127.0.0.1:1/send',
  brevoCalls: [] as CapturedBrevo[],
  cloudflareCalls: [] as CapturedCloudflare[],
  brevoMode: 'ok' as 'ok' | 'quota_402',
  cloudflareFailOnce: false,
}))

vi.mock('@infra/mail/factories/make-send-email.service', () => ({
  makeSendEmailUseCase: () => {
    const brevoSender = new BrevoMailSender({
      apiKey: 'e2e-brevo-key',
      senderEmail: 'equipe@apologetia.com.br',
      senderName: 'ApologetIA',
      replyToEmail: 'equipe@apologetia.com.br',
      apiBaseUrl: state.brevoBaseUrl,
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
      endpointUrl: state.cloudflareUrl,
      secret: 'e2e-cf-notify-secret',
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

vi.mock('@modules/churches/factories/make-find-nearest-churches.service', () => {
  let instance: FindNearestChurchesUseCase | null = null
  return {
    makeFindNearestChurchesUseCase: () => {
      if (instance) return instance
      const repo = new PrismaChurchesRepository(new PrismaErrorMapper(churchesPrismaErrorMapping))
      const fakeCepToLatLon = {
        execute: async () => ok({ userLat: -22.8115, userLon: -43.3264, precision: 'ROOFTOP' }),
      }
      const fakeRouting = {
        getDistances: async ({ destinations }: { destinations: Array<{ lat: number; lon: number }> }) =>
          ok(destinations.map(() => ({ distance: 0.18 }))),
      }
      instance = new FindNearestChurchesUseCase(
        fakeCepToLatLon as never,
        new FindNearbyChurchesKnnUseCase(repo),
        new CalculateChurchRouteDistancesUseCase(fakeRouting as never),
        {
          redis: getRedisCache(),
          options: makeNearestChurchesCacheOptions(undefined),
          defaultProfile: RoutingProfile.PEDESTRIAN,
        },
      )
      return instance
    },
  }
})

vi.mock('@common/messages/constants/workers/workers', async (original) => {
  const { WORKER_CONSTANTS } = await original<typeof import('@common/messages/constants/workers/workers')>()
  return { WORKER_CONSTANTS: { ...WORKER_CONSTANTS, QUEUE: { ...WORKER_CONSTANTS.QUEUE, BACKOFF_DELAY_MS: 20 } } }
})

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
import { makeOutboxDispatchStrategyRegistry } from '@infra/outbox/jobs/make-outbox-dispatch-registry'
import { OutboxProcessor } from '@infra/outbox/jobs/outbox-processor'
import { closeOutboxDispatchQueue, getOutboxDispatchQueue } from '@infra/outbox/queue/outbox-dispatch-queue'
import { startOutboxDispatchWorker } from '@infra/outbox/workers/outbox-dispatch-worker'
import { PrismaOutboxRepository } from '@infra/outbox/repositories/prisma-outbox-event.repository'
import { closeAllRedisConnections, getRedisCache } from '@infra/redis/clients/clients'
import { FindNearestChurchesUseCase } from '@modules/churches/services/find-nearest-churches.service'
import { FindNearbyChurchesKnnUseCase } from '@modules/churches/services/find-nearby-churches-knn.service'
import { CalculateChurchRouteDistancesUseCase } from '@modules/churches/services/calculate-church-route-distances.service'
import { PrismaChurchesRepository } from '@modules/churches/repositories/prisma-churches.repository'
import { churchesPrismaErrorMapping } from '@modules/churches/repositories/errors/churches-prisma-error-mapping'
import { makeNearestChurchesCacheOptions } from '@modules/churches/services/church-lookup-cache-policy'
import { RoutingProfile } from '@common/types/routing-profile/routing-profile-enum'
import { ok } from '@common/utils/result'

const WEBHOOK_SECRET = 'e2e-brevo-webhook-secret-value'

let brevoServer: http.Server
let cloudflareServer: http.Server
let dispatchWorker: ReturnType<typeof startOutboxDispatchWorker>
let mailWorker: ReturnType<typeof startMailWorker>

const envSnapshot = {
  FORMS_NOTIFICATION_EMAILS_ENABLED: env.FORMS_NOTIFICATION_EMAILS_ENABLED,
  BREVO_WEBHOOK_SECRET: env.BREVO_WEBHOOK_SECRET,
}

function startLoopbackBrevo(): Promise<http.Server> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as CapturedBrevo['body']
        state.brevoCalls.push({
          url: req.url ?? '',
          apiKey: typeof req.headers['api-key'] === 'string' ? req.headers['api-key'] : undefined,
          body,
        })
        if (state.brevoMode === 'quota_402') {
          res.writeHead(402, { 'Content-Type': 'application/json', 'Retry-After': '3600' })
          res.end(JSON.stringify({ code: 'not_enough_credits', message: 'Daily 300-email quota reached' }))
          return
        }
        res.writeHead(201, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ messageId: `<e2e-brevo-${state.brevoCalls.length}@smtp-relay.mailin.fr>` }))
      })
    })
    srv.listen(0, '127.0.0.1', () => resolve(srv))
  })
}

function startLoopbackCloudflare(): Promise<http.Server> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as CapturedCloudflare['body']
        state.cloudflareCalls.push({
          url: req.url ?? '',
          notifySecret: typeof req.headers['x-notify-secret'] === 'string' ? req.headers['x-notify-secret'] : undefined,
          body,
        })
        if (state.cloudflareFailOnce) {
          state.cloudflareFailOnce = false
          res.writeHead(503, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Transient edge outage' }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({ success: true, messageId: `<e2e-cf-${state.cloudflareCalls.length}@apologetia.com.br>` }),
        )
      })
    })
    srv.listen(0, '127.0.0.1', () => resolve(srv))
  })
}

async function resetState() {
  state.brevoCalls = []
  state.cloudflareCalls = []
  state.brevoMode = 'ok'
  state.cloudflareFailOnce = false
  await prisma.$transaction([
    prisma.outboxEvent.deleteMany(),
    prisma.mailChannelControl.deleteMany(),
    prisma.emailSuppression.deleteMany(),
    prisma.marketingConsent.deleteMany(),
    prisma.formSubmission.deleteMany(),
    prisma.church.deleteMany(),
  ])
  await getOutboxDispatchQueue().obliterate({ force: true })
  await getMailQueue().obliterate({ force: true })
  await getRedisCache().flushdb()
}

beforeAll(async () => {
  brevoServer = await startLoopbackBrevo()
  cloudflareServer = await startLoopbackCloudflare()
  state.brevoBaseUrl = `http://127.0.0.1:${(brevoServer.address() as AddressInfo).port}`
  state.cloudflareUrl = `http://127.0.0.1:${(cloudflareServer.address() as AddressInfo).port}/send`

  ;(env as { FORMS_NOTIFICATION_EMAILS_ENABLED: boolean }).FORMS_NOTIFICATION_EMAILS_ENABLED = true
  ;(env as { BREVO_WEBHOOK_SECRET?: string }).BREVO_WEBHOOK_SECRET = WEBHOOK_SECRET

  await app.ready()

  const outboxRepo = new PrismaOutboxRepository(
    new DatabaseContext(),
    new PrismaErrorMapper({}),
    new PrismaErrorMapper({}),
  )
  const processor = new OutboxProcessor(outboxRepo, makeOutboxDispatchStrategyRegistry())
  dispatchWorker = startOutboxDispatchWorker(processor)
  mailWorker = startMailWorker(outboxRepo)
  await Promise.all([dispatchWorker.waitUntilReady(), mailWorker.waitUntilReady()])
})

beforeEach(async () => {
  await resetState()
})

afterEach(async () => {
  await resetState()
})

afterAll(async () => {
  ;(env as { FORMS_NOTIFICATION_EMAILS_ENABLED: boolean }).FORMS_NOTIFICATION_EMAILS_ENABLED =
    envSnapshot.FORMS_NOTIFICATION_EMAILS_ENABLED
  ;(env as { BREVO_WEBHOOK_SECRET?: string }).BREVO_WEBHOOK_SECRET = envSnapshot.BREVO_WEBHOOK_SECRET

  await dispatchWorker.close()
  await mailWorker.close()
  await closeOutboxDispatchQueue()
  await getMailQueue().obliterate({ force: true })
  await getMailQueue().close()
  await new Promise<void>((resolve) => brevoServer.close(() => resolve()))
  await new Promise<void>((resolve) => cloudflareServer.close(() => resolve()))
  await closeAllRedisConnections()
  await app.close()
  await prisma.$disconnect()
})

describe('Unified Dual-Channel E2E Integration (Seams 1, 2, 3 — automatic OutboxDispatchWorker)', () => {
  it('Seam 1: POST /forms/submit-form splits user -> Brevo and staff -> Cloudflare Worker automatically, and isolates Brevo HTTP 402', async () => {
    // 1A: Happy path — automatic dispatch from POST without manual sweep
    const res1 = await request(app.server).post('/forms/submit-form').set('x-forwarded-for', '198.51.100.111').send({
      name: 'Billy',
      lastName: 'Ralf',
      email: 'billy1ralf@gmail.com',
      phone: '21987654321',
      decisaoPorCristo: true,
      religiousDataConsent: true,
      location: 'Jardim América, Rio de Janeiro',
    })
    expect(res1.statusCode).toBe(201)

    await vi.waitFor(
      async () => {
        expect(state.brevoCalls).toHaveLength(1)
        expect(state.cloudflareCalls).toHaveLength(1)
        expect(await prisma.outboxEvent.count()).toBe(0)
      },
      { timeout: 10_000, interval: 40 },
    )

    expect(state.brevoCalls[0].body.to[0].email).toBe('billy1ralf@gmail.com')
    expect(state.brevoCalls[0].body.replyTo?.email).toBe('equipe@apologetia.com.br')
    expect(state.cloudflareCalls[0].notifySecret).toBe('e2e-cf-notify-secret')
    expect(state.cloudflareCalls[0].body.replyTo).toBe('billy1ralf@gmail.com')
    expect(state.cloudflareCalls[0].body.subject).toMatch(/^\[Decisão\] Billy Ralf — #[0-9A-F]{6}$/)

    // 1B: Brevo hits HTTP 402 quota -> staff STILL delivers via Cloudflare, user deferred with attempts=0
    state.brevoMode = 'quota_402'
    const res2 = await request(app.server).post('/forms/submit-form').set('x-forwarded-for', '198.51.100.112').send({
      name: 'Pedro',
      lastName: 'Amaro',
      email: 'pedroaamaro45@gmail.com',
      decisaoPorCristo: false,
    })
    expect(res2.statusCode).toBe(201)

    await vi.waitFor(
      async () => {
        expect(state.cloudflareCalls).toHaveLength(2)
        const pending = await prisma.outboxEvent.findFirst({ where: { status: 'PENDING' } })
        expect(pending?.lastErrorCode).toBe('BREVO_QUOTA_EXCEEDED')
        expect(pending?.attempts).toBe(0)
        expect(pending?.pendingRecipients).toEqual(['user'])
      },
      { timeout: 10_000, interval: 40 },
    )

    const brevoCtrl = await prisma.mailChannelControl.findUnique({ where: { channel: 'brevo' } })
    const cfCtrl = await prisma.mailChannelControl.findUnique({ where: { channel: 'cloudflare-worker' } })
    expect(brevoCtrl?.pausedUntil).toBeInstanceOf(Date)
    expect(cfCtrl?.pausedUntil).toBeNull()
  })

  it('Seam 2: GET /churches/nearest (PostGIS KNN) -> POST /churches/search-leads delivers exclusively via Cloudflare (0 Brevo calls) and retries 503', async () => {
    await prisma.church.create({
      data: {
        name: 'Igreja Batista Carisma',
        denomination: 'OTHER',
        address: 'R. Atílio Vivacqua, 101 - Jardim América, Rio de Janeiro - RJ, 21240-440',
        lat: -22.8115,
        lon: -43.3264,
      },
    })

    const nearestRes = await request(app.server)
      .get('/churches/nearest')
      .set('x-forwarded-for', '198.51.100.113')
      .query({ cep: '21240440', mode: 'pedestrian' })

    expect(nearestRes.statusCode).toBe(200)
    const nearestName = (nearestRes.body as { nearestChurchesInfo: Array<{ name: string }> }).nearestChurchesInfo[0]
      ?.name
    expect(nearestName).toBe('Igreja Batista Carisma')

    // Inject transient 503 on first Cloudflare delivery to verify automatic BullMQ retry
    state.cloudflareFailOnce = true
    const leadRes = await request(app.server)
      .post('/churches/search-leads')
      .set('x-forwarded-for', '198.51.100.114')
      .send({
        email: 'pedro.amaro@faithtech.com',
        phone: '(21) 99999-0000',
        cep: '21240-440',
        mode: 'pedestrian',
        nearestChurchName: nearestName,
      })

    expect(leadRes.statusCode).toBe(202)

    await vi.waitFor(
      async () => {
        expect(state.cloudflareCalls).toHaveLength(2)
        expect(await prisma.outboxEvent.count()).toBe(0)
      },
      { timeout: 10_000, interval: 40 },
    )

    expect(state.brevoCalls).toHaveLength(0)
    const delivered = state.cloudflareCalls[1]
    expect(delivered.notifySecret).toBe('e2e-cf-notify-secret')
    expect(delivered.body.replyTo).toBe('pedro.amaro@faithtech.com')
    expect(delivered.body.subject).toMatch(/^\[Busca de Igreja\] CEP 21240-440 — #[0-9A-F]{6}$/)
    expect(delivered.body.html).toContain('Igreja Batista Carisma')
  })

  it('Seam 3: POST /webhooks/brevo hard_bounce blocks future Brevo calls (0 credits) while staff still receives Cloudflare notification', async () => {
    const webhookRes = await request(app.server)
      .post('/webhooks/brevo')
      .set('x-brevo-webhook-secret', WEBHOOK_SECRET)
      .send({
        event: 'hard_bounce',
        email: 'bounce-e2e@example.com',
        'message-id': '<bounce-e2e-1@smtp-relay.mailin.fr>',
      })
    expect(webhookRes.statusCode).toBe(200)
    expect(webhookRes.body).toEqual({ ok: true, suppressed: true })

    const formRes = await request(app.server).post('/forms/submit-form').set('x-forwarded-for', '198.51.100.115').send({
      name: 'Visitante',
      lastName: 'Suprimido',
      email: 'bounce-e2e@example.com',
      decisaoPorCristo: false,
    })
    expect(formRes.statusCode).toBe(201)

    await vi.waitFor(
      async () => {
        expect(state.cloudflareCalls).toHaveLength(1)
        const failed = await prisma.outboxEvent.findFirst({ where: { status: 'FAILED' } })
        expect(failed?.permanentRecipientKeys).toEqual(['user'])
      },
      { timeout: 10_000, interval: 40 },
    )

    // Zero HTTP requests ever sent to Brevo for the suppressed recipient
    expect(state.brevoCalls).toHaveLength(0)
    expect(state.cloudflareCalls[0].body.subject).toMatch(/^\[Contato\] Visitante Suprimido — #[0-9A-F]{6}$/)
  })
})
