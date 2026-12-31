/**
 * Integration — Full end-to-end Brevo Outbox pipeline:
 *   POST /forms/submit-form (Fastify) -> Postgres (FormSubmission + OutboxEvent)
 *   -> OutboxProcessor (single-staff FormSubmissionDispatchStrategy -> equipe@apologetia.com.br)
 *   -> BullMQ / Redis -> MailWorker -> BrevoMailSender -> local HTTP /v3/smtp/email
 *
 * Proves the real wiring across HTTP, Prisma transaction, Outbox, Redis/BullMQ,
 * React Email ApologetIA templates, Brevo v3 REST headers/payload, and selective retry.
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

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

const brevoState = vi.hoisted(() => ({
  baseUrl: 'http://127.0.0.1:1',
  captured: [] as CapturedBrevoRequest[],
  failOnceForEmail: null as string | null,
}))

vi.mock('@infra/mail/factories/make-send-email.service', () => ({
  makeSendEmailUseCase: () =>
    new SendEmailUseCase(
      new BrevoMailSender({
        apiKey: 'it-brevo-api-key',
        senderEmail: 'equipe@apologetia.com.br',
        senderName: 'ApologetIA',
        replyToEmail: 'equipe@apologetia.com.br',
        apiBaseUrl: brevoState.baseUrl,
        timeoutMs: 5_000,
        circuitBreaker: {
          enabled: false,
          failureThreshold: 0.5,
          samplingWindowMs: 60_000,
          minThroughput: 2,
          halfOpenAfterMs: 30_000,
        },
      }),
    ),
}))

// Keep BullMQ backoff fast during the selective-retry integration test.
vi.mock('@common/messages/constants/workers/workers', async (original) => {
  const { WORKER_CONSTANTS } = await original<typeof import('@common/messages/constants/workers/workers')>()
  return { WORKER_CONSTANTS: { ...WORKER_CONSTANTS, QUEUE: { ...WORKER_CONSTANTS.QUEUE, BACKOFF_DELAY_MS: 20 } } }
})

import { app } from 'app'
import { env } from '@config/env/index'
import { BrevoMailSender } from '@infra/mail/brevo-mail-sender'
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
import { FormSubmissionDispatchStrategy } from '@modules/forms/strategies/form-submission-dispatch.strategy'

const STAFF_EMAIL = 'equipe@apologetia.com.br'
const TEST_EMAIL_PREFIX = 'brevo-it-'

let server: http.Server
let worker: ReturnType<typeof startMailWorker>
let processor: OutboxProcessor
let previousNotificationsFlag: boolean

function startMockBrevoServer(): Promise<http.Server> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as CapturedBrevoRequest['body']
        const recipient = parsed.to[0]?.email ?? ''

        brevoState.captured.push({
          url: req.url ?? '',
          method: req.method ?? '',
          apiKey: typeof req.headers['api-key'] === 'string' ? req.headers['api-key'] : undefined,
          body: parsed,
        })

        if (brevoState.failOnceForEmail && recipient === brevoState.failOnceForEmail) {
          brevoState.failOnceForEmail = null
          res.writeHead(503, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ message: 'Transient Brevo outage' }))
          return
        }

        res.writeHead(201, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ messageId: `<brevo-it-${brevoState.captured.length}@smtp-relay.mailin.fr>` }))
      })
    })
    srv.listen(0, '127.0.0.1', () => resolve(srv))
  })
}

async function cleanupTestData() {
  await prisma.marketingConsent.deleteMany({ where: { email: { startsWith: TEST_EMAIL_PREFIX } } })
  await prisma.formSubmission.deleteMany({ where: { email: { startsWith: TEST_EMAIL_PREFIX } } })
  await prisma.outboxEvent.deleteMany()
  await getMailQueue().obliterate({ force: true })
}

beforeAll(async () => {
  previousNotificationsFlag = env.FORMS_NOTIFICATION_EMAILS_ENABLED
  ;(env as { FORMS_NOTIFICATION_EMAILS_ENABLED: boolean }).FORMS_NOTIFICATION_EMAILS_ENABLED = true

  server = await startMockBrevoServer()
  const { port } = server.address() as AddressInfo
  brevoState.baseUrl = `http://127.0.0.1:${port}`

  await app.ready()

  const outboxRepo = new PrismaOutboxRepository(
    new DatabaseContext(),
    new PrismaErrorMapper({}),
    new PrismaErrorMapper({}),
  )
  const registry = new OutboxDispatchStrategyRegistry([
    [OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED, new FormSubmissionDispatchStrategy(STAFF_EMAIL)],
  ])
  processor = new OutboxProcessor(outboxRepo, registry)
  worker = startMailWorker(outboxRepo)
})

beforeEach(async () => {
  brevoState.captured = []
  brevoState.failOnceForEmail = null
  await cleanupTestData()
})

afterEach(async () => {
  await cleanupTestData()
})

afterAll(async () => {
  ;(env as { FORMS_NOTIFICATION_EMAILS_ENABLED: boolean }).FORMS_NOTIFICATION_EMAILS_ENABLED = previousNotificationsFlag
  await worker.close()
  await getMailQueue().obliterate({ force: true })
  await getMailQueue().close()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await closeAllRedisConnections()
  await app.close()
  await prisma.$disconnect()
})

describe('Brevo + Outbox full integration (HTTP -> Postgres -> BullMQ -> Brevo v3 REST)', () => {
  it('delivers ApologetIA welcome + single staff email to equipe@apologetia.com.br over HTTP to /v3/smtp/email and clears the outbox row', async () => {
    const visitorEmail = `${TEST_EMAIL_PREFIX}happy@example.com`

    const res = await request(app.server).post('/forms/submit-form').set('x-forwarded-for', '198.51.100.77').send({
      name: 'Lucas',
      lastName: 'Almeida',
      email: visitorEmail,
      phone: '21987654321',
      decisaoPorCristo: true,
      religiousDataConsent: true,
      location: 'Niterói, RJ',
      marketingOptIn: true,
    })

    expect(res.statusCode).toBe(201)

    await processor.processPendingEvents()

    await vi.waitFor(
      async () => {
        expect(brevoState.captured).toHaveLength(2)
        expect(await prisma.outboxEvent.count()).toBe(0)
      },
      { timeout: 5_000, interval: 25 },
    )

    for (const call of brevoState.captured) {
      expect(call.method).toBe('POST')
      expect(call.url).toBe('/v3/smtp/email')
      expect(call.apiKey).toBe('it-brevo-api-key')
      expect(call.body.sender).toEqual({ name: 'ApologetIA', email: 'equipe@apologetia.com.br' })
      expect(call.body.subject).not.toMatch(/[\r\n]/)
    }

    const recipients = brevoState.captured.map((c) => c.body.to[0].email)
    expect(recipients).toEqual([visitorEmail, STAFF_EMAIL])

    expect(brevoState.captured[0].body.replyTo).toEqual({ email: 'equipe@apologetia.com.br' })
    expect(brevoState.captured[0].body.htmlContent).toContain('Olá, Lucas!')
    expect(brevoState.captured[0].body.htmlContent).toContain('sua decisão por Jesus')
    expect(brevoState.captured[1].body.replyTo).toEqual({ email: visitorEmail })
    expect(brevoState.captured[1].body.subject).toMatch(/^\[Decisão\] Lucas Almeida — #[0-9A-F]{6}$/)
    expect(brevoState.captured[1].body.htmlContent).toContain('Lucas Almeida')
    expect(brevoState.captured[1].body.htmlContent).toContain('Niterói, RJ')
  })

  it('selectively retries only the staff email that failed with HTTP 503 without re-sending the visitor email', async () => {
    const visitorEmail = `${TEST_EMAIL_PREFIX}retry@example.com`
    brevoState.failOnceForEmail = STAFF_EMAIL

    const res = await request(app.server).post('/forms/submit-form').set('x-forwarded-for', '198.51.100.78').send({
      name: 'Ana',
      lastName: 'Costa',
      email: visitorEmail,
      decisaoPorCristo: false,
    })

    expect(res.statusCode).toBe(201)

    await processor.processPendingEvents()

    await vi.waitFor(
      async () => {
        expect(await prisma.outboxEvent.count()).toBe(0)
      },
      { timeout: 6_000, interval: 25 },
    )

    const countByRecipient = (email: string) => brevoState.captured.filter((c) => c.body.to[0].email === email).length

    expect(countByRecipient(visitorEmail)).toBe(1)
    expect(countByRecipient(STAFF_EMAIL)).toBe(2)
  })
})
