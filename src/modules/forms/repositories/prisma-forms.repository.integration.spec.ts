/** Forms on Docker Postgres: the same contract as the double, plus what only the database enforces. */
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { isErr, isOk } from '@common/utils/result'
import { prisma } from '@infra/database/prisma'
import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { FormAlreadyExistsError } from '@modules/forms/errors/form-already-exists-error'
import { FormNotFoundError } from '@modules/forms/errors/form-not-found-error'
import { formsPrismaErrorMapping } from './errors/forms-prisma-error-mapping'
import { describeFormsRepositoryContract } from './forms-repository.contract'
import { PrismaFormsRepository } from './prisma-forms.repository'

const forms = new PrismaFormsRepository(new DatabaseContext(), new PrismaErrorMapper(formsPrismaErrorMapping))
const empty = () => prisma.formSubmission.deleteMany()

afterAll(async () => {
  await empty()
  await prisma.$disconnect()
})

describeFormsRepositoryContract('Prisma + Postgres', async () => {
  await empty()
  return forms
})

describe('what the database guarantees', () => {
  beforeEach(empty)

  it('keeps one form per address when the same person sends twice at once', async () => {
    const form = {
      name: 'Ana',
      lastName: 'Lima',
      email: 'a@example.com',
      decisaoPorCristo: false,
      religiousDataConsent: false,
      marketingOptIn: false,
    }

    const results = await Promise.all([forms.create(form), forms.create(form), forms.create(form)])

    expect(results.filter(isOk)).toHaveLength(1)
    expect(results.filter(isErr).map(({ error }) => error.constructor)).toEqual([
      FormAlreadyExistsError,
      FormAlreadyExistsError,
    ])
    expect(await prisma.formSubmission.count()).toBe(1)
  })

  it('reports an opt-in on a form that no longer exists', async () => {
    const result = await forms.recordMarketingOptIn(2_000_000_000)

    expect(isErr(result) && result.error).toBeInstanceOf(FormNotFoundError)
  })
})
