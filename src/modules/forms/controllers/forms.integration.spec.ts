/**
 * Integration — POST /forms/submit-form against a real Docker Postgres.
 * Covers HTTP validation, the form + outbox write committed in one transaction,
 * the duplicate-email conflict, and transactional rollback on an outbox failure.
 *
 * Needs the compose stack up. Runs in CI and before every push (project `integration`).
 *
 * The route's own e-mails are muted by default now (FORMS_NOTIFICATION_EMAILS_ENABLED),
 * so this suite turns them on: what it proves is the e-mail outbox path, which
 * still exists and is one variable away from production.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

const { enqueueOutboxDispatch } = vi.hoisted(() => ({ enqueueOutboxDispatch: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@infra/outbox/queue/outbox-dispatch-queue', () => ({ enqueueOutboxDispatch }))

import { app } from 'app'
import { env } from '@config/env/index'
import { prisma } from '@infra/database/prisma'
import { closeAllRedisConnections } from '@infra/redis/clients/clients'
import { PrismaOutboxRepository } from '@infra/outbox/repositories/prisma-outbox-event.repository'
import { err } from '@common/utils/result'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'

const VALID = {
  name: 'Maria',
  lastName: 'Souza',
  email: 'forms-it@example.com',
  decisaoPorCristo: true,
  religiousDataConsent: true,
  location: 'Recife, PE',
}

async function wipe() {
  await prisma.formSubmission.deleteMany({ where: { email: { contains: 'forms-it' } } })
  await prisma.outboxEvent.deleteMany()
}

const emailsEnabledBefore = env.FORMS_NOTIFICATION_EMAILS_ENABLED

beforeAll(async () => {
  env.FORMS_NOTIFICATION_EMAILS_ENABLED = true
  await app.ready()
})

beforeEach(async () => {
  vi.clearAllMocks()
  enqueueOutboxDispatch.mockResolvedValue(undefined)
  await wipe()
})

afterEach(async () => {
  await wipe()
})

afterAll(async () => {
  env.FORMS_NOTIFICATION_EMAILS_ENABLED = emailsEnabledBefore
  await app.close()
  await closeAllRedisConnections() // rate-limit plugin holds getRedisRateLimit()
  await prisma.$disconnect()
})

describe('POST /forms/submit-form (integration, real Postgres)', () => {
  it('201 → persists the form row and a PENDING outbox event in the same transaction', async () => {
    const res = await request(app.server).post('/forms/submit-form').set('x-forwarded-for', '198.51.100.10').send(VALID)

    expect(res.statusCode).toBe(201)
    expect(res.body.sanitizedFormSubmission).toMatchObject({
      name: 'Maria',
      lastName: 'Souza',
      email: 'forms-it@example.com',
      decisaoPorCristo: true,
      location: 'Recife, PE',
    })

    const form = await prisma.formSubmission.findUnique({ where: { email: 'forms-it@example.com' } })
    expect(form).not.toBeNull()
    expect(form?.ipAddress).toBeTruthy() // request.ip captured server-side

    const events = await prisma.outboxEvent.findMany({
      where: { type: OUTBOX_EVENT_TYPES.FORM_STAFF_EMAIL_REQUESTED },
    })
    expect(events).toHaveLength(1)
    expect(events[0].status).toBe('PENDING')
    // ipAddress is deliberately kept out of the persisted outbox payload.
    expect(JSON.stringify(events[0].payload)).not.toContain('198.51.100.10')
    expect((events[0].payload as Record<string, unknown>).email).toBe('forms-it@example.com')
  })

  it('201 → stores a masked phone as digits in the row and the outbox payload', async () => {
    const res = await request(app.server)
      .post('/forms/submit-form')
      .set('x-forwarded-for', '198.51.100.14')
      .send({ ...VALID, email: 'forms-it-phone@example.com', phone: '(21) 98765-4321' })

    expect(res.statusCode).toBe(201)
    expect(res.body.sanitizedFormSubmission.phone).toBe('21987654321')
    const form = await prisma.formSubmission.findUnique({ where: { email: 'forms-it-phone@example.com' } })
    expect(form?.phone).toBe('21987654321')
    const [event] = await prisma.outboxEvent.findMany({
      where: { type: OUTBOX_EVENT_TYPES.FORM_STAFF_EMAIL_REQUESTED },
    })
    expect((event.payload as Record<string, unknown>).phone).toBe('21987654321')
  })

  it('201 → stores NULL when the phone is blank or absent', async () => {
    await request(app.server)
      .post('/forms/submit-form')
      .set('x-forwarded-for', '198.51.100.15')
      .send({ ...VALID, email: 'forms-it-blank@example.com', phone: '' })
    await request(app.server).post('/forms/submit-form').set('x-forwarded-for', '198.51.100.15').send(VALID)

    const forms = await prisma.formSubmission.findMany({ where: { email: { contains: 'forms-it' } } })
    expect(forms.map((form) => form.phone)).toEqual([null, null])
  })

  it('409 on a duplicate email and writes no second row', async () => {
    await request(app.server).post('/forms/submit-form').set('x-forwarded-for', '198.51.100.12').send(VALID)
    const dup = await request(app.server)
      .post('/forms/submit-form')
      .set('x-forwarded-for', '198.51.100.12')
      .send({ ...VALID, name: 'Outra', lastName: 'Pessoa' })

    expect(dup.statusCode).toBe(409)
    expect(dup.body.code).toBe('FORM_ALREADY_EXISTS')

    expect(await prisma.formSubmission.count({ where: { email: 'forms-it@example.com' } })).toBe(1)
    expect(await prisma.outboxEvent.count({ where: { type: OUTBOX_EVENT_TYPES.FORM_STAFF_EMAIL_REQUESTED } })).toBe(1)
  })

  it.each([
    // The form's minimum is 2 (VALIDATION_LIMITS.FORM_NAME_MIN); 'ab' is now a valid name.
    ['name too short', { ...VALID, name: 'a' }],
    ['invalid email', { ...VALID, email: 'not-an-email' }],
    ['missing decisaoPorCristo', { name: 'Maria', lastName: 'Souza', email: 'forms-it-x@example.com' }],
    ['invalid phone', { ...VALID, phone: '(20) 1234-5678' }],
  ])('400 on %s and touches neither table', async (_label, payload) => {
    const res = await request(app.server)
      .post('/forms/submit-form')
      .set('x-forwarded-for', '198.51.100.13')
      .send(payload)

    expect(res.statusCode).toBe(400)
    expect(await prisma.formSubmission.count({ where: { email: { contains: 'forms-it' } } })).toBe(0)
    expect(await prisma.outboxEvent.count({ where: { type: OUTBOX_EVENT_TYPES.FORM_STAFF_EMAIL_REQUESTED } })).toBe(0)
  })

  it('rolls the whole transaction back when the outbox insert fails — no orphan form row', async () => {
    const spy = vi
      .spyOn(PrismaOutboxRepository.prototype, 'create')
      .mockResolvedValue(err(new DatabaseQueryError(new Error('injected outbox failure'))))

    const res = await request(app.server)
      .post('/forms/submit-form')
      .set('x-forwarded-for', '198.51.100.14')
      .send({ ...VALID, email: 'forms-it-rollback@example.com' })

    expect(spy).toHaveBeenCalled()
    expect(res.statusCode).toBeGreaterThanOrEqual(500)

    // The form insert happened inside the same tx and must have been rolled back.
    expect(await prisma.formSubmission.findUnique({ where: { email: 'forms-it-rollback@example.com' } })).toBeNull()
    expect(enqueueOutboxDispatch).not.toHaveBeenCalled()

    spy.mockRestore()
  })
})
