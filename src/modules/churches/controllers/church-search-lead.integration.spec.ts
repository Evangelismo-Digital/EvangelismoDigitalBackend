/**
 * Integration — Complete Church Search Lead -> Outbox -> BullMQ -> Cloudflare Email Worker Relay:
 *   POST /churches/search-leads (Fastify + Zod + Redis rate limit)
 *   -> Postgres (OutboxEvent ChurchSearchLeadCreated)
 *   -> OutboxProcessor (ChurchSearchLeadDispatchStrategy)
 *   -> BullMQ / Redis -> MailWorker -> CloudflareWorkerMailSender -> local HTTP /send
 *
 * Proves zero Brevo calls, X-Notify-Secret authentication, ApologetIA mobile-first HTML,
 * validation 400 rejection, and automatic BullMQ retry on transient HTTP 503.
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

interface CapturedWorkerRequest {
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

const relayState = vi.hoisted(() => ({
  endpointUrl: 'http://127.0.0.1:1/send',
  captured: [] as CapturedWorkerRequest[],
  brevoSpy: vi.fn(),
  failOnce: false,
}))

vi.mock('@infra/mail/factories/make-send-email.service', () => ({
  makeSendEmailUseCase: () =>
    new SendEmailUseCase({
      send(req) {
        if (req.channel === 'cloudflare-worker') {
          return new CloudflareWorkerMailSender({
            endpointUrl: relayState.endpointUrl,
            secret: 'it-notify-secret-32-bytes-minimum',
            senderEmail: 'equipe@apologetia.com.br',
            timeoutMs: 5_000,
          }).send(req)
        }
        relayState.brevoSpy(req)
        throw new Error('Brevo must never be called for church-search leads')
      },
    }),
}))

vi.mock('@common/messages/constants/workers/workers', async (original) => {
  const { WORKER_CONSTANTS } = await original<typeof import('@common/messages/constants/workers/workers')>()
  return { WORKER_CONSTANTS: { ...WORKER_CONSTANTS, QUEUE: { ...WORKER_CONSTANTS.QUEUE, BACKOFF_DELAY_MS: 20 } } }
})

import { app } from 'app'
import { CloudflareWorkerMailSender } from '@infra/mail/cloudflare-worker-mail-sender'
import { SendEmailUseCase } from '@infra/mail/services/send-email.service'
import { prisma } from '@infra/database/prisma'
import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { getMailQueue } from '@infra/mail/queue/mail-queue'
import { startMailWorker } from '@infra/mail/workers/mail-worker'
import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'
import { OutboxProcessor } from '@infra/outbox/jobs/outbox-processor'
import { OutboxDispatchStrategyRegistry } from '@infra/outbox/jobs/outbox-dispatch-strategy-registry'
import { PrismaOutboxRepository } from '@infra/outbox/repositories/prisma-outbox-event.repository'
import { closeAllRedisConnections } from '@infra/redis/clients/clients'
import { ChurchSearchLeadDispatchStrategy } from '@modules/churches/strategies/church-search-lead-dispatch.strategy'

let server: http.Server
let worker: ReturnType<typeof startMailWorker>
let processor: OutboxProcessor

function startMockWorkerRelay(): Promise<http.Server> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as CapturedWorkerRequest['body']
        relayState.captured.push({
          url: req.url ?? '',
          method: req.method ?? '',
          notifySecret: typeof req.headers['x-notify-secret'] === 'string' ? req.headers['x-notify-secret'] : undefined,
          body: parsed,
        })

        if (relayState.failOnce) {
          relayState.failOnce = false
          res.writeHead(503, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'Transient worker error' }))
          return
        }

        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: true, messageId: `<cf-it-${relayState.captured.length}@apologetia.com.br>` }))
      })
    })
    srv.listen(0, '127.0.0.1', () => resolve(srv))
  })
}

async function cleanup() {
  await prisma.outboxEvent.deleteMany()
  await getMailQueue().obliterate({ force: true })
}

beforeAll(async () => {
  server = await startMockWorkerRelay()
  const { port } = server.address() as AddressInfo
  relayState.endpointUrl = `http://127.0.0.1:${port}/send`

  await app.ready()

  const outboxRepo = new PrismaOutboxRepository(
    new DatabaseContext(),
    new PrismaErrorMapper({}),
    new PrismaErrorMapper({}),
  )
  const registry = new OutboxDispatchStrategyRegistry([
    [OUTBOX_EVENT_TYPES.CHURCH_SEARCH_LEAD_CREATED, new ChurchSearchLeadDispatchStrategy('equipe@apologetia.com.br')],
  ])
  processor = new OutboxProcessor(outboxRepo, registry)
  worker = startMailWorker(outboxRepo)
})

beforeEach(async () => {
  relayState.captured = []
  relayState.failOnce = false
  relayState.brevoSpy.mockClear()
  await cleanup()
})

afterEach(async () => {
  await cleanup()
})

afterAll(async () => {
  await worker.close()
  await getMailQueue().obliterate({ force: true })
  await getMailQueue().close()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await closeAllRedisConnections()
  await app.close()
  await prisma.$disconnect()
})

describe('POST /churches/search-leads (integration: HTTP -> Outbox -> BullMQ -> Cloudflare Worker Relay)', () => {
  it('202 -> dispatches ApologetIA church-search email via Cloudflare Worker with X-Notify-Secret, 0 Brevo calls, and clears outbox', async () => {
    const res = await request(app.server).post('/churches/search-leads').set('x-forwarded-for', '198.51.100.91').send({
      email: '  Maria@Email.com ',
      phone: '(21) 98765-4321',
      cep: '24020-085',
      mode: 'pedestrian',
      nearestChurchName: 'Igreja Batista Central',
    })

    expect(res.statusCode).toBe(202)
    expect(res.body).toEqual({ ok: true })

    await processor.processPendingEvents()

    await vi.waitFor(
      async () => {
        expect(relayState.captured).toHaveLength(1)
        expect(await prisma.outboxEvent.count()).toBe(0)
      },
      { timeout: 5_000, interval: 25 },
    )

    expect(relayState.brevoSpy).not.toHaveBeenCalled()
    const [call] = relayState.captured
    expect(call.method).toBe('POST')
    expect(call.url).toBe('/send')
    expect(call.notifySecret).toBe('it-notify-secret-32-bytes-minimum')
    expect(call.body.replyTo).toBe('maria@email.com')
    expect(call.body.subject).toMatch(/^\[Busca de Igreja\] CEP 24020-085 — #[0-9A-F]{6}$/)
    expect(call.body.html).toContain('Nova busca de igreja')
    expect(call.body.html).toContain('Igreja Batista Central')
    expect(call.body.html).toContain('(21) 98765-4321')
    expect(call.body.text).toContain('CEP: 24020-085')
  })

  it('retries automatically on transient 503 from Cloudflare Worker and deletes outbox row once delivered', async () => {
    relayState.failOnce = true

    const res = await request(app.server).post('/churches/search-leads').set('x-forwarded-for', '198.51.100.92').send({
      email: 'joao@email.com',
      phone: '',
      cep: '24230100',
      mode: 'transport',
      nearestChurchName: null,
    })

    expect(res.statusCode).toBe(202)

    await processor.processPendingEvents()

    await vi.waitFor(
      async () => {
        expect(relayState.captured).toHaveLength(2)
        expect(await prisma.outboxEvent.count()).toBe(0)
      },
      { timeout: 6_000, interval: 25 },
    )

    expect(relayState.captured[1].body.html).toContain('nenhuma encontrada')
    expect(relayState.captured[1].body.html).toContain('não informado')
    expect(relayState.brevoSpy).not.toHaveBeenCalled()
  })

  it('400 on invalid email or CEP without persisting an outbox event', async () => {
    const res = await request(app.server).post('/churches/search-leads').set('x-forwarded-for', '198.51.100.93').send({
      email: 'not-an-email',
      cep: '123',
      mode: 'pedestrian',
      nearestChurchName: null,
    })

    expect(res.statusCode).toBe(400)
    expect(await prisma.outboxEvent.count()).toBe(0)
  })
})
