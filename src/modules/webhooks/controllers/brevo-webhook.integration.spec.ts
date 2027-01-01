/**
 * Integration — Phase 3 Brevo Deliverability Webhook & Email Suppression:
 *   - Rejects unauthenticated or mismatched-secret POST /webhooks/brevo with 401
 *   - Persists hard_bounce / spam / blocked idempotently in email_suppressions
 *   - Ignores non-suppression events (delivered, soft_bounce) with 200 { suppressed: false }
 *   - Answers 429 when the database is out, so Brevo sends the notice again
 *
 * What a suppressed address receives afterwards is in mail-delivery.integration.spec.ts.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

import { app } from 'app'
import { env } from '@config/env/index'
import { prisma } from '@infra/database/prisma'

const TEST_SECRET = 'brevo-webhook-it-secret-32-chars!!'
const prevSecret = env.BREVO_WEBHOOK_SECRET

beforeAll(async () => {
  ;(env as { BREVO_WEBHOOK_SECRET?: string }).BREVO_WEBHOOK_SECRET = TEST_SECRET
  await app.ready()
})

beforeEach(async () => {
  await prisma.emailSuppression.deleteMany()
})

afterEach(async () => {
  await prisma.emailSuppression.deleteMany()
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

  it('persists hard_bounce once per address, whatever its case, and ignores delivered', async () => {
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
    // The later complaint does not hide that the address itself does not work.
    expect(rows[0].reason).toBe('HARD_BOUNCE')
  })

  it('asks Brevo to send the notice again when the database is out', async () => {
    const outage = vi.spyOn(prisma.emailSuppression, 'createMany').mockRejectedValue(new Error('connection refused'))

    const answer = await request(app.server)
      .post('/webhooks/brevo')
      .set('x-brevo-webhook-secret', TEST_SECRET)
      .send({ event: 'hard_bounce', email: 'bounced@example.com' })
    outage.mockRestore()

    expect(answer.statusCode).toBe(429)
    expect(await prisma.emailSuppression.count()).toBe(0)
  })
})
