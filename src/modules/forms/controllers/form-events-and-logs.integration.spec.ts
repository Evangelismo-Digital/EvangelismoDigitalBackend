/**
 * Integration — what POST /forms/submit-form leaves behind, on real Postgres:
 * one outbox event per e-mail, saved with the form, and no personal data in the logs.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

const { enqueueOutboxDispatch } = vi.hoisted(() => ({ enqueueOutboxDispatch: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@infra/outbox/queue/outbox-dispatch-queue', () => ({ enqueueOutboxDispatch }))

import { app } from 'app'
import { env } from '@config/env/index'
import { prisma } from '@infra/database/prisma'
import { logger } from '@infra/logger'
import { closeAllRedisConnections } from '@infra/redis/clients/clients'

const DECISION = {
  name: 'Mariazinha',
  lastName: 'Figueiredo',
  email: 'form-events-it@example.com',
  phone: '(21) 98765-4321',
  decisaoPorCristo: true,
  religiousDataConsent: true,
  location: 'Quixeramobim, CE',
}

const emailsEnabledBefore = env.FORMS_NOTIFICATION_EMAILS_ENABLED

const submit = () => request(app.server).post('/forms/submit-form').send(DECISION)
const savedEvents = () => prisma.outboxEvent.findMany({ orderBy: { id: 'asc' } })

beforeAll(async () => {
  env.FORMS_NOTIFICATION_EMAILS_ENABLED = true
  await app.ready()
})

beforeEach(async () => {
  vi.clearAllMocks()
  await prisma.outboxEvent.deleteMany()
  await prisma.formSubmission.deleteMany({ where: { email: DECISION.email } })
})

afterAll(async () => {
  env.FORMS_NOTIFICATION_EMAILS_ENABLED = emailsEnabledBefore
  await prisma.outboxEvent.deleteMany()
  await prisma.formSubmission.deleteMany({ where: { email: DECISION.email } })
  await app.close()
  await closeAllRedisConnections()
  await prisma.$disconnect()
})

describe('a new form', () => {
  it('saves one event for the visitor e-mail and another for the staff e-mail', async () => {
    const answer = await submit()

    expect(answer.statusCode).toBe(201)
    const events = await savedEvents()
    expect(events.map((event) => [event.type, event.status])).toEqual([
      ['FormVisitorEmailRequested', 'PENDING'],
      ['FormStaffEmailRequested', 'PENDING'],
    ])
  })

  it('wakes the worker once for each of them', async () => {
    await submit()

    const woken = enqueueOutboxDispatch.mock.calls.map(([event]) => (event as { publicId: string }).publicId)
    expect(woken).toEqual((await savedEvents()).map((event) => event.publicId))
  })

  it('gives the visitor event only what that e-mail needs', async () => {
    await submit()

    const [visitor, staff] = await savedEvents()
    expect(visitor.payload).toEqual({ name: 'Mariazinha', email: DECISION.email, decisaoPorCristo: true })
    expect(staff.payload).toMatchObject({ lastName: 'Figueiredo', phone: '21987654321', location: 'Quixeramobim, CE' })
  })

  it('writes who sent it, and what they decided, to no log line', async () => {
    const lines: unknown[] = []
    const spies = (['info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => void lines.push(args)),
    )

    await submit()
    for (const spy of spies) spy.mockRestore()

    const written = JSON.stringify(lines)
    expect(written).toContain('Formulário recebido com sucesso')
    for (const personal of [
      'Mariazinha',
      'Figueiredo',
      DECISION.email,
      '21987654321',
      'Quixeramobim',
      'decisaoPorCristo',
    ]) {
      expect(written).not.toContain(personal)
    }
  })
})
