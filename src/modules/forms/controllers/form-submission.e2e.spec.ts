import request from 'supertest'
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from 'app'
import { prisma } from '@infra/database/prisma'

/** Each request from its own client, so the forms rate limit never couples two tests. */
const clientIp = () => `198.51.100.${randomInt(1, 255)}`

function submission() {
  return {
    name: 'Maria',
    lastName: 'Silva',
    email: `form${randomUUID().slice(0, 12)}@example.com`,
    phone: '(21) 98765-4321',
    decisaoPorCristo: true,
  }
}

beforeAll(async () => {
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

describe('POST /forms/submit-form', () => {
  it('stores a submission (phone as digits) and answers 201 with it', async () => {
    const form = submission()

    const response = await request(app.server).post('/forms/submit-form').set('x-forwarded-for', clientIp()).send(form)

    expect(response.status).toBe(201)
    expect(response.body.sanitizedFormSubmission).toMatchObject({
      name: 'Maria',
      lastName: 'Silva',
      email: form.email,
      phone: '21987654321',
      decisaoPorCristo: true,
    })
    expect(await prisma.formSubmission.findUnique({ where: { email: form.email } })).toMatchObject({
      phone: '21987654321',
    })
  })

  it('refuses a second submission with the same e-mail', async () => {
    const form = submission()
    await request(app.server).post('/forms/submit-form').set('x-forwarded-for', clientIp()).send(form)

    const response = await request(app.server).post('/forms/submit-form').set('x-forwarded-for', clientIp()).send(form)

    expect(response.status).toBe(409)
    expect(await prisma.formSubmission.count({ where: { email: form.email } })).toBe(1)
  })
})
