/**
 * The signup store against Docker Postgres: the same contract as the double, plus
 * what only Postgres can prove — many workers draining one tray, on its own clock.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isOk } from '@common/utils/result'
import { prisma } from '@infra/database/prisma'
import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { PrismaMarketingConsentRepository } from './prisma-marketing-consent.repository'
import { describeMarketingConsentRepositoryContract } from './marketing-consent-repository.contract'

const repository = () => new PrismaMarketingConsentRepository(new DatabaseContext(prisma))

async function truncate() {
  // Not TRUNCATE, which rewrites files on disk: 28 tests start here. The signups go with their form.
  await prisma.formSubmission.deleteMany()
}

async function createSubmission(email: string): Promise<number> {
  const { id } = await prisma.formSubmission.create({
    data: { email, name: 'Maria', lastName: 'Souza', decisaoPorCristo: false },
  })
  return id
}

async function passTime(ms: number) {
  await prisma.$executeRaw`
    UPDATE marketing_consents SET
      consented_at = consented_at - ${ms} * interval '1 millisecond',
      next_attempt_at = next_attempt_at - ${ms} * interval '1 millisecond',
      lease_until = lease_until - ${ms} * interval '1 millisecond',
      finished_at = finished_at - ${ms} * interval '1 millisecond'`
}

beforeAll(async () => {
  await prisma.$connect()
})

afterAll(async () => {
  await truncate()
  await prisma.$disconnect()
})

describeMarketingConsentRepositoryContract('Prisma + Postgres', {
  create: async () => {
    await truncate()
    return repository()
  },
  createSubmission,
  passTime,
})

describe('several workers on one tray', () => {
  it('delivers each of 200 signups exactly once between two workers racing for all of them', async () => {
    await truncate()
    const people = Array.from({ length: 200 }, (_, i) => `person${i}@example.com`)
    await prisma.formSubmission.createMany({
      data: people.map((email) => ({ email, name: 'Maria', lastName: 'Souza', decisaoPorCristo: false })),
    })
    const forms = await prisma.formSubmission.findMany()
    const signups = await prisma.marketingConsent.createManyAndReturn({
      data: forms.map(({ id, email }) => ({
        formSubmissionId: id,
        email,
        listId: '0b5f8a52-1d0e-4c55-9a3e-2f6b7d1c9e40',
        source: 'test',
        consentTextVersion: 'v1',
      })),
    })
    const ids = signups.map((signup) => signup.publicId)

    const delivered: string[] = []
    const work = async (order: string[]) => {
      const store = repository()
      for (const id of order) {
        const claim = await store.claim(id, [0])
        if (!isOk(claim) || !claim.value.claimed) continue
        delivered.push(id)
        await store.finish(claim.value.signup, { status: 'SUCCEEDED', reason: 'created', httpStatus: 201 })
      }
    }
    await Promise.all([work(ids), work([...ids]), work([...ids].reverse())])

    expect(delivered).toHaveLength(200)
    expect(new Set(delivered).size).toBe(200)
  })
})
