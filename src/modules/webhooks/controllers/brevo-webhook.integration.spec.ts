/**
 * Integration — Phase 3 Brevo Deliverability Webhook & Email Suppression:
 *   - Rejects unauthenticated or mismatched-secret POST /webhooks/brevo with 401
 *   - Persists hard_bounce / spam / blocked idempotently in email_suppressions
 *   - Ignores non-suppression events (delivered, soft_bounce) with 200 { suppressed: false }
 *   - MailWorker skips suppressed Brevo recipients with ZERO Brevo API calls/credits spent
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

const { sendSpy, mockRedisSet, mockRedisGet, mockRedisDel } = vi.hoisted(() => ({
  sendSpy: vi.fn(),
  mockRedisSet: vi.fn(),
  mockRedisGet: vi.fn(),
  mockRedisDel: vi.fn(),
}))

vi.mock('@infra/mail/factories/make-send-email.service', () => ({
  makeSendEmailUseCase: () => ({ execute: sendSpy }),
}))

vi.mock('@infra/redis/clients/clients', async (original) => {
  const actual = await original<typeof import('@infra/redis/clients/clients')>()
  return {
    ...actual,
    getRedisCache: () => ({ set: mockRedisSet, get: mockRedisGet, del: mockRedisDel }),
  }
})

import { UnrecoverableError, type Job } from 'bullmq'
import { app } from 'app'
import { env } from '@config/env/index'
import { prisma } from '@infra/database/prisma'
import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { PrismaOutboxRepository } from '@infra/outbox/repositories/prisma-outbox-event.repository'
import { IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { PrismaEmailSuppressionRepository } from '@infra/mail/repositories/prisma-email-suppression.repository'
import { createMailJobProcessor } from '@infra/mail/workers/mail-worker'
import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'
import type { IOutboxDispatchData } from '@infra/outbox/interfaces/outbox-dispatch-data.interface'
import { isOk } from '@common/utils/result'

const TEST_SECRET = 'brevo-webhook-it-secret-32-chars!!'
const prevSecret = env.BREVO_WEBHOOK_SECRET

beforeAll(async () => {
  ;(env as { BREVO_WEBHOOK_SECRET?: string }).BREVO_WEBHOOK_SECRET = TEST_SECRET
  await app.ready()
})

beforeEach(async () => {
  vi.clearAllMocks()
  mockRedisSet.mockResolvedValue('OK')
  mockRedisGet.mockResolvedValue(null)
  mockRedisDel.mockResolvedValue(1)
  await prisma.emailSuppression.deleteMany()
  await prisma.outboxEvent.deleteMany()
})

afterEach(async () => {
  await prisma.emailSuppression.deleteMany()
  await prisma.outboxEvent.deleteMany()
})

afterAll(async () => {
  ;(env as { BREVO_WEBHOOK_SECRET?: string }).BREVO_WEBHOOK_SECRET = prevSecret
  await app.close()
  await prisma.$disconnect()
})

describe('POST /webhooks/brevo & EmailSuppression (Phase 3)', () => {
  it('returns 401 when X-Brevo-Webhook-Secret is missing or invalid', async () => {
    const noHeader = await request(app.server).post('/webhooks/brevo').send({
      event: 'hard_bounce',
      email: 'bad@example.com',
    })
    const wrongHeader = await request(app.server)
      .post('/webhooks/brevo')
      .set('x-brevo-webhook-secret', 'wrong-secret-value-123456')
      .send({ event: 'hard_bounce', email: 'bad@example.com' })

    expect(noHeader.statusCode).toBe(401)
    expect(wrongHeader.statusCode).toBe(401)
    expect(await prisma.emailSuppression.count()).toBe(0)
  })

  it('persists hard_bounce idempotently, ignores delivered, and causes MailWorker to skip Brevo with 0 credits spent', async () => {
    const delivered = await request(app.server)
      .post('/webhooks/brevo')
      .set('x-brevo-webhook-secret', TEST_SECRET)
      .send({ event: 'delivered', email: 'good@example.com' })
    expect(delivered.statusCode).toBe(200)
    expect(delivered.body).toEqual({ ok: true, suppressed: false })

    const bounce1 = await request(app.server)
      .post('/webhooks/brevo')
      .set('x-brevo-webhook-secret', TEST_SECRET)
      .send({ event: 'hard_bounce', email: '  Bounced@Example.com ', 'message-id': '<msg-1@brevo>' })
    const bounce2 = await request(app.server)
      .post('/webhooks/brevo')
      .set('x-brevo-webhook-secret', TEST_SECRET)
      .send({ event: 'spam', email: 'bounced@example.com', 'message-id': '<msg-2@brevo>' })

    expect(bounce1.statusCode).toBe(200)
    expect(bounce1.body).toEqual({ ok: true, suppressed: true })
    expect(bounce2.statusCode).toBe(200)

    const rows = await prisma.emailSuppression.findMany()
    expect(rows).toHaveLength(1)
    expect(rows[0].email).toBe('bounced@example.com')
    expect(rows[0].reason).toBe('SPAM')

    // Now MailWorker must skip sending to bounced@example.com without calling Brevo at all
    const outboxRepo = new PrismaOutboxRepository(
      new DatabaseContext(),
      new PrismaErrorMapper({}),
      new PrismaErrorMapper({}),
    )
    const created = await outboxRepo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: { name: 'Test', email: 'bounced@example.com' },
    })
    if (!isOk(created)) throw new Error('setup')
    await outboxRepo.claim({
      publicId: created.value.publicId,
      fromStatus: IOutboxEventStatus.PENDING,
      expectedVersion: 0,
    })

    const processor = createMailJobProcessor(outboxRepo, undefined, new PrismaEmailSuppressionRepository())
    const job = {
      id: created.value.publicId,
      attemptsMade: 1,
      opts: { attempts: 3 },
      data: {
        publicId: created.value.publicId,
        dispatchVersion: 1,
        attemptNumber: 1,
        emails: [
          {
            to: 'bounced@example.com',
            recipientKey: 'user',
            channel: 'brevo',
            subject: 'Boas-vindas',
            message: 'Oi',
            html: '<p>Oi</p>',
          },
        ],
      },
      updateData: vi.fn(),
    } as unknown as Job<IOutboxDispatchData>

    await expect(processor(job)).rejects.toBeInstanceOf(UnrecoverableError)
    expect(sendSpy).not.toHaveBeenCalled()

    const failedRow = await prisma.outboxEvent.findUnique({ where: { publicId: created.value.publicId } })
    expect(failedRow?.status).toBe('FAILED')
    expect(failedRow?.permanentRecipientKeys).toEqual(['user'])
  })
})
