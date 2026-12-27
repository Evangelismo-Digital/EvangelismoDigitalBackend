import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Prisma } from '@prisma/client'
import { err, ok } from '@common/utils/result'
import type { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { FormAlreadyExistsError } from '@modules/forms/errors/form-already-exists-error'
import { FormNotFoundError } from '@modules/forms/errors/form-not-found-error'
import { formsPrismaErrorMapping } from './errors/forms-prisma-error-mapping'
import type { NewFormSubmission } from './forms-repository.interface'
import { PrismaFormsRepository } from './prisma-forms.repository'

/**
 * What is sent to Prisma, and what each answer becomes. The real queries run in
 * the integration spec next to this one, which the mutation runner cannot see.
 */
const NOW = new Date('2026-12-26T12:00:00Z')
const table = { create: vi.fn(), findFirst: vi.fn(), update: vi.fn() }
const forms = new PrismaFormsRepository(
  { client: { formSubmission: table } } as unknown as DatabaseContext,
  new PrismaErrorMapper(formsPrismaErrorMapping),
)

const form: NewFormSubmission = {
  name: 'Maria',
  lastName: 'Souza',
  email: 'maria@example.com',
  decisaoPorCristo: false,
  religiousDataConsent: false,
  marketingOptIn: false,
}
const stored = { id: 7, ...form }

const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError('failed', { code, clientVersion: 'test' })

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  return () => vi.useRealTimers()
})

describe('PrismaFormsRepository.create', () => {
  it('stores a form without consents, and dates none', async () => {
    table.create.mockResolvedValue(stored)

    expect(await forms.create(form)).toEqual(ok(stored))
    expect(table.create).toHaveBeenCalledExactlyOnceWith({
      data: {
        ...form,
        religiousDataConsentAt: null,
        religiousDataConsentTextVersion: null,
        marketingOptInAt: null,
      },
    })
  })

  it.each([
    [
      'the religious-data consent, with its text version',
      { decisaoPorCristo: true, religiousDataConsent: true },
      { religiousDataConsentAt: NOW, religiousDataConsentTextVersion: '2026-12-v1', marketingOptInAt: null },
    ],
    [
      'the marketing opt-in',
      { marketingOptIn: true },
      { religiousDataConsentAt: null, religiousDataConsentTextVersion: null, marketingOptInAt: NOW },
    ],
  ])('dates %s, and only that one', async (_label, ticked, proof) => {
    table.create.mockResolvedValue(stored)

    await forms.create({ ...form, ...ticked })

    expect(table.create).toHaveBeenCalledExactlyOnceWith({ data: { ...form, ...ticked, ...proof } })
  })

  it('reports an address that already has a form', async () => {
    table.create.mockRejectedValue(prismaError('P2002'))

    expect(await forms.create(form)).toEqual(err(new FormAlreadyExistsError()))
  })
})

describe('PrismaFormsRepository.findByEmail', () => {
  it('gives back the form of that address', async () => {
    table.findFirst.mockResolvedValue(stored)

    expect(await forms.findByEmail(form.email)).toEqual(ok(stored))
    expect(table.findFirst).toHaveBeenCalledExactlyOnceWith({ where: { email: form.email } })
  })

  it('says "not found" when there is none', async () => {
    table.findFirst.mockResolvedValue(null)

    expect(await forms.findByEmail(form.email)).toEqual(err(new FormNotFoundError()))
  })

  it('reports a database failure as one, never as "not found"', async () => {
    table.findFirst.mockRejectedValue(new Error('connection lost'))

    expect(await forms.findByEmail(form.email)).toMatchObject({
      success: false,
      error: { body: { code: 'DATABASE_QUERY_FAILURE' } },
    })
  })
})

describe('PrismaFormsRepository.recordMarketingOptIn', () => {
  it('ticks and dates the opt-in of that form', async () => {
    table.update.mockResolvedValue(stored)

    expect(await forms.recordMarketingOptIn(7)).toEqual(ok(undefined))
    expect(table.update).toHaveBeenCalledExactlyOnceWith({
      where: { id: 7 },
      data: { marketingOptIn: true, marketingOptInAt: NOW },
    })
  })

  it('reports a form that no longer exists', async () => {
    table.update.mockRejectedValue(prismaError('P2025'))

    expect(await forms.recordMarketingOptIn(7)).toEqual(err(new FormNotFoundError()))
  })
})
