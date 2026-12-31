/**
 * Integration — Dual-Channel Brevo Quota Simulation & Recovery (Seam 2C):
 *   - Proves FormSubmission consumes ONLY 1 Brevo credit (user) + 1 Cloudflare Worker call (staff = 0 Brevo credits)
 *   - Simulates exact daily Brevo quota exhaustion (HTTP 402):
 *       - Brevo channel pauses in Postgres (MailChannelControl)
 *       - Cloudflare Worker STILL delivers staff immediately (channel isolation!)
 *       - Deferred user email stays PENDING with nextAttemptAt & attempts preserved (not burned)
 *       - Expired password reset token deferred during quota window is discarded on recovery
 *       - Valid deferred form delivers cleanly once the Brevo quota window resets
 *   - Consumes ZERO real Brevo/Cloudflare credits (100% local HTTP stubs).
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const simState = vi.hoisted(() => ({
  brevoUrl: 'http://127.0.0.1:1',
  cfUrl: 'http://127.0.0.1:1/send',
  brevoRemainingQuota: 300,
  brevoAccepted: [] as Array<{ to: string; subject: string }>,
  brevoQuotaRejections: 0,
  cfAccepted: [] as Array<{ replyTo?: string; subject: string }>,
}))

vi.mock('@infra/mail/factories/make-send-email.service', () => ({
  makeSendEmailUseCase: () =>
    new SendEmailUseCase({
      send(req) {
        if (req.channel === 'cloudflare-worker') {
          return new CloudflareWorkerMailSender({
            endpointUrl: simState.cfUrl,
            secret: 'it-dual-channel-secret',
            senderEmail: 'equipe@apologetia.com.br',
            timeoutMs: 5_000,
          }).send(req)
        }
        return new BrevoMailSender({
          apiKey: 'it-sim-brevo-key',
          senderEmail: 'equipe@apologetia.com.br',
          senderName: 'ApologetIA',
          replyToEmail: 'equipe@apologetia.com.br',
          apiBaseUrl: simState.brevoUrl,
          timeoutMs: 5_000,
          circuitBreaker: {
            enabled: false,
            failureThreshold: 0.5,
            samplingWindowMs: 60_000,
            minThroughput: 2,
            halfOpenAfterMs: 30_000,
          },
        }).send(req)
      },
    }),
}))

import { BrevoMailSender } from '@infra/mail/brevo-mail-sender'
import { CloudflareWorkerMailSender } from '@infra/mail/cloudflare-worker-mail-sender'
import { SendEmailUseCase } from '@infra/mail/services/send-email.service'
import { PrismaMailChannelControlRepository } from '@infra/mail/repositories/prisma-mail-channel-control.repository'
import { prisma } from '@infra/database/prisma'
import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { getMailQueue } from '@infra/mail/queue/mail-queue'
import { startMailWorker } from '@infra/mail/workers/mail-worker'
import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'
import { OutboxProcessor } from '@infra/outbox/jobs/outbox-processor'
import { OutboxDispatchStrategyRegistry } from '@infra/outbox/jobs/outbox-dispatch-strategy-registry'
import { PrismaOutboxRepository } from '@infra/outbox/repositories/prisma-outbox-event.repository'
import { IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { closeAllRedisConnections, getRedisCache } from '@infra/redis/clients/clients'
import { FormSubmissionDispatchStrategy } from '@modules/forms/strategies/form-submission-dispatch.strategy'
import { PasswordResetDispatchStrategy } from '@modules/auth/strategies/password-reset-dispatch.strategy'
import { isOk } from '@common/utils/result'

let brevoServer: http.Server
let cfServer: http.Server
let outboxRepo: PrismaOutboxRepository
let channelControl: PrismaMailChannelControlRepository
let processor: OutboxProcessor
let mailWorker: ReturnType<typeof startMailWorker>

function startSimServers(): Promise<[http.Server, http.Server]> {
  const bSrv = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        to: Array<{ email: string }>
        subject: string
      }
      if (simState.brevoRemainingQuota <= 0) {
        simState.brevoQuotaRejections += 1
        res.writeHead(402, { 'Content-Type': 'application/json', 'Retry-After': '1' })
        res.end(JSON.stringify({ code: 'not_enough_credits', message: 'Daily quota exhausted' }))
        return
      }
      simState.brevoRemainingQuota -= 1
      simState.brevoAccepted.push({ to: body.to[0].email, subject: body.subject })
      res.writeHead(201, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ messageId: `<sim-brevo-${simState.brevoAccepted.length}@apologetia.com.br>` }))
    })
  })

  const cSrv = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { replyTo?: string; subject: string }
      simState.cfAccepted.push({ replyTo: body.replyTo, subject: body.subject })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, messageId: `<sim-cf-${simState.cfAccepted.length}@apologetia.com.br>` }))
    })
  })

  return Promise.all([
    new Promise<http.Server>((resolve) => bSrv.listen(0, '127.0.0.1', () => resolve(bSrv))),
    new Promise<http.Server>((resolve) => cSrv.listen(0, '127.0.0.1', () => resolve(cSrv))),
  ])
}

async function cleanup() {
  await prisma.outboxEvent.deleteMany()
  await prisma.mailChannelControl.deleteMany()
  await getMailQueue().obliterate({ force: true })
  const keys = await getRedisCache().keys('idempotency:email:*')
  if (keys.length > 0) await getRedisCache().del(...keys)
}

beforeAll(async () => {
  ;[brevoServer, cfServer] = await startSimServers()
  simState.brevoUrl = `http://127.0.0.1:${(brevoServer.address() as AddressInfo).port}`
  simState.cfUrl = `http://127.0.0.1:${(cfServer.address() as AddressInfo).port}/send`

  outboxRepo = new PrismaOutboxRepository(new DatabaseContext(), new PrismaErrorMapper({}), new PrismaErrorMapper({}))
  channelControl = new PrismaMailChannelControlRepository()
  const registry = new OutboxDispatchStrategyRegistry([
    [OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED, new FormSubmissionDispatchStrategy('equipe@apologetia.com.br')],
    [OUTBOX_EVENT_TYPES.PASSWORD_RESET_REQUESTED, new PasswordResetDispatchStrategy()],
  ])
  processor = new OutboxProcessor(outboxRepo, registry)
  mailWorker = startMailWorker(outboxRepo, channelControl)
})

beforeEach(async () => {
  simState.brevoRemainingQuota = 300
  simState.brevoAccepted = []
  simState.brevoQuotaRejections = 0
  simState.cfAccepted = []
  await cleanup()
})

afterEach(async () => {
  await cleanup()
})

afterAll(async () => {
  await mailWorker.close()
  await getMailQueue().obliterate({ force: true })
  await getMailQueue().close()
  await Promise.all([
    new Promise<void>((resolve) => brevoServer.close(() => resolve())),
    new Promise<void>((resolve) => cfServer.close(() => resolve())),
  ])
  await closeAllRedisConnections()
  await prisma.$disconnect()
})

describe('Dual-Channel Brevo Quota Exhaustion, Channel Isolation & Recovery (Seam 2C)', () => {
  it('consumes 1 Brevo credit per form (staff -> Cloudflare), pauses only Brevo on HTTP 402 without burning attempts, discards expired reset, and resumes cleanly', async () => {
    // Only 1 Brevo credit remaining in the simulated day
    simState.brevoRemainingQuota = 1

    const form1 = await outboxRepo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: { name: 'Ana', lastName: 'Lima', email: 'ana@sim.test', decisaoPorCristo: true },
    })
    const form2 = await outboxRepo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: { name: 'Bruno', lastName: 'Costa', email: 'bruno@sim.test', decisaoPorCristo: false },
    })
    if (!isOk(form1) || !isOk(form2)) throw new Error('setup')

    // Process form1 first -> consumes the last 1 Brevo credit (user) + 1 Cloudflare call (staff)
    await processor.processSingleEvent(form1.value)
    await vi.waitFor(
      async () => {
        expect(simState.brevoAccepted).toHaveLength(1)
        expect(simState.cfAccepted).toHaveLength(1)
        expect(await prisma.outboxEvent.findUnique({ where: { publicId: form1.value.publicId } })).toBeNull()
      },
      { timeout: 5_000, interval: 25 },
    )

    // Process form2 while Brevo quota is 0 -> staff STILL delivers via Cloudflare, user defers cleanly!
    await processor.processSingleEvent(form2.value)
    await vi.waitFor(
      async () => {
        expect(simState.cfAccepted).toHaveLength(2)
        const row = await prisma.outboxEvent.findUnique({ where: { publicId: form2.value.publicId } })
        expect(row?.status).toBe('PENDING')
        expect(row?.attempts).toBe(0)
        expect(row?.pendingRecipients).toEqual(['user'])
        expect(row?.lastErrorCode).toBe('BREVO_QUOTA_EXCEEDED')
      },
      { timeout: 5_000, interval: 25 },
    )

    // Verify Brevo channel is paused in Postgres while Cloudflare Worker is NOT paused
    const brevoState = await channelControl.getChannelState('brevo')
    const cfState = await channelControl.getChannelState('cloudflare-worker')
    expect(isOk(brevoState) && brevoState.value.paused).toBe(true)
    expect(isOk(cfState) && cfState.value.paused).toBe(false)

    // Create an already-expired password reset event (simulating token expiring during quota outage)
    const expiredReset = await outboxRepo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.PASSWORD_RESET_REQUESTED,
      payload: {
        userPublicId: 'u-exp',
        name: 'Carlos',
        email: 'carlos@sim.test',
        token: 'dead-token',
        tokenExpiresAt: new Date(Date.now() - 1_000).toISOString(),
      },
      expiresAt: new Date(Date.now() - 1_000),
    })
    if (!isOk(expiredReset)) throw new Error('setup')

    // Simulate quota window renewal: replenish Brevo credits & clear pause + make form2 due now
    simState.brevoRemainingQuota = 300
    await channelControl.recordSuccess('brevo')
    await prisma.outboxEvent.update({
      where: { publicId: form2.value.publicId },
      data: { nextAttemptAt: new Date(Date.now() - 1_000) },
    })

    // Sweep pending events: expiredReset is discarded (0 sends), form2 sends ONLY 'user' (never re-sends 'staff'!)
    await processor.processPendingEvents()
    await vi.waitFor(
      async () => {
        expect(await prisma.outboxEvent.count()).toBe(0)
        expect(simState.brevoAccepted).toHaveLength(2)
      },
      { timeout: 5_000, interval: 25 },
    )

    // Staff was NEVER duplicated for form2 (still exactly 2 Cloudflare calls total!)
    expect(simState.cfAccepted).toHaveLength(2)
    expect(simState.brevoAccepted.map((m) => m.to)).toEqual(['ana@sim.test', 'bruno@sim.test'])
  })
})
