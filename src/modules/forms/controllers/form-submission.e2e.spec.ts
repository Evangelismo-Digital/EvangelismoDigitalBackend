import request from 'supertest'
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { app } from 'app'
import { prisma } from '@infra/database/prisma'
import {
  getMarketingSignupQueue,
  closeMarketingSignupQueue,
  marketingSignupJobId,
} from '@modules/marketing/jobs/marketing-signup-queue'
import { MARKETING_CONSENT_TEXT_VERSION } from '@modules/marketing/constants/consent'

/** Each request from its own client, so the forms rate limit never couples two tests. */
const clientIp = () => `198.51.100.${randomInt(1, 255)}`

function submission() {
  return {
    name: 'Maria',
    lastName: 'Silva',
    email: `form${randomUUID().slice(0, 12)}@example.com`,
    phone: '(21) 98765-4321',
    decisaoPorCristo: true,
    religiousDataConsent: true,
  }
}

beforeAll(async () => {
  await app.ready()
})

afterAll(async () => {
  await closeMarketingSignupQueue()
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
      decisaoPorCristo: true,
      religiousDataConsent: true,
      religiousDataConsentAt: expect.any(Date),
      religiousDataConsentTextVersion: '2026-12-v1',
    })
  })

  it('stores the contact without the decision when the 18+ consent is missing', async () => {
    const { religiousDataConsent: _missing, ...form } = submission()

    const response = await request(app.server).post('/forms/submit-form').set('x-forwarded-for', clientIp()).send(form)

    expect(response.status).toBe(201)
    expect(response.body.sanitizedFormSubmission.decisaoPorCristo).toBe(false)
    expect(await prisma.formSubmission.findUnique({ where: { email: form.email } })).toMatchObject({
      decisaoPorCristo: false,
      religiousDataConsent: false,
      religiousDataConsentAt: null,
      religiousDataConsentTextVersion: null,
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

describe('POST /forms/submit-form — marketing opt-in', () => {
  async function submit(body: Record<string, unknown>) {
    return request(app.server).post('/forms/submit-form').set('x-forwarded-for', clientIp()).send(body)
  }

  async function consentsFor(email: string) {
    return prisma.marketingConsent.findMany({ where: { email }, orderBy: { id: 'asc' } })
  }

  it('records one PENDING consent for an explicit opt-in, pinned to the configured list', async () => {
    const form = submission()

    const response = await submit({ ...form, marketingOptIn: true })

    expect(response.status).toBe(201)
    const consents = await consentsFor(form.email)
    expect(consents).toHaveLength(1)
    expect(consents[0]).toMatchObject({
      status: 'PENDING',
      attempts: 0,
      firstName: 'Maria',
      lastName: 'Silva',
      listId: process.env.CTCT_LIST_ID,
      source: 'forms.submit-form',
      consentTextVersion: MARKETING_CONSENT_TEXT_VERSION,
    })
  })

  it('answers exactly what it answers without the opt-in', async () => {
    const plain = submission()
    const optedIn = { ...submission(), marketingOptIn: true }

    const [without, withOptIn] = [await submit(plain), await submit(optedIn)]

    expect(withOptIn.status).toBe(without.status)
    expect(Object.keys(withOptIn.body)).toEqual(Object.keys(without.body))
    expect(Object.keys(withOptIn.body.sanitizedFormSubmission).sort()).toEqual(
      Object.keys(without.body.sanitizedFormSubmission).sort(),
    )
  })

  it('hands the consent to the marketing queue by reference only, after commit', async () => {
    const form = submission()
    await submit({ ...form, marketingOptIn: true })
    const [consent] = await consentsFor(form.email)

    const job = await vi.waitFor(
      async () => {
        const found = await getMarketingSignupQueue().getJob(marketingSignupJobId(consent))
        if (!found) throw new Error('not enqueued yet')
        return found
      },
      { timeout: 5_000, interval: 50 },
    )

    expect(job.data).toEqual({ publicId: consent.publicId })
    await job.remove()
  })

  it.each([
    ['absent', undefined],
    ['false', false],
    ['the string "true"', 'true'],
    ['the string "false"', 'false'],
    ['1', 1],
  ])('stores the form but no consent when the opt-in is %s', async (_label, marketingOptIn) => {
    const form = submission()

    const response = await submit({ ...form, marketingOptIn })

    expect(response.status).toBe(201)
    expect(await prisma.formSubmission.count({ where: { email: form.email } })).toBe(1)
    expect(await consentsFor(form.email)).toHaveLength(0)
  })

  it('stores the form but skips marketing for an address over 50 characters', async () => {
    const form = { ...submission(), email: `${'m'.repeat(35)}${randomUUID().slice(0, 4)}@example.com` }
    expect(form.email).toHaveLength(51)

    const response = await submit({ ...form, marketingOptIn: true })

    expect(response.status).toBe(201)
    expect(await consentsFor(form.email)).toHaveLength(0)
  })

  const formFor = (email: string) => prisma.formSubmission.findUniqueOrThrow({ where: { email } })

  it('keeps the proof of consent on the form: ticked or not, and when', async () => {
    const [ticked, unticked] = [submission(), submission()]
    const before = Date.now()
    await submit({ ...ticked, marketingOptIn: true })
    await submit(unticked)

    const proof = await formFor(ticked.email)
    expect(proof.marketingOptIn).toBe(true)
    expect(proof.marketingOptInAt?.getTime()).toBeGreaterThanOrEqual(before)
    expect(await formFor(unticked.email)).toMatchObject({ marketingOptIn: false, marketingOptInAt: null })
  })

  it('refuses a returning address with the usual 409, but saves its opt-in', async () => {
    const form = submission()
    const plain = await submit(form)
    expect(plain.status).toBe(201)
    const usualConflict = await submit(form)
    const original = await formFor(form.email)

    const response = await submit({ ...form, name: 'Outra', phone: undefined, marketingOptIn: true })

    expect(response.status).toBe(409)
    expect(response.body).toEqual(usualConflict.body)
    const { marketingOptIn, marketingOptInAt, updatedAt, ...rest } = await formFor(form.email)
    expect(marketingOptIn).toBe(true)
    expect(marketingOptInAt).toBeInstanceOf(Date)
    expect(updatedAt.getTime()).toBeGreaterThanOrEqual(original.updatedAt.getTime())
    expect(original).toMatchObject(rest)
    expect(await consentsFor(form.email)).toMatchObject([{ status: 'PENDING', formSubmissionId: original.id }])
  })

  it('never takes an opt-in back when the form is sent again without the tick', async () => {
    const form = submission()
    await submit({ ...form, marketingOptIn: true })
    const { marketingOptInAt } = await formFor(form.email)

    expect((await submit({ ...form, marketingOptIn: false })).status).toBe(409)

    expect(await formFor(form.email)).toMatchObject({ marketingOptIn: true, marketingOptInAt })
    expect(await consentsFor(form.email)).toMatchObject([{ status: 'PENDING' }])
  })

  it('leaves one signup to deliver when someone opts in twice', async () => {
    const form = submission()
    await submit({ ...form, marketingOptIn: true })
    await submit({ ...form, marketingOptIn: true })

    expect(await consentsFor(form.email)).toMatchObject([
      { status: 'SUPERSEDED', lastReason: 'newer_opt_in' },
      { status: 'PENDING' },
    ])
  })

  it('no longer queues the form e-mails by default (Web3Forms sends them)', async () => {
    const form = submission()

    await submit(form)

    const events = await prisma.outboxEvent.findMany({ where: { type: 'FormSubmissionCreated' } })
    expect(events.filter((event) => JSON.stringify(event.payload).includes(form.email))).toHaveLength(0)
  })
})
