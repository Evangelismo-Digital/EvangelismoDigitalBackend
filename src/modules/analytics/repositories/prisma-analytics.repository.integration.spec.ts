/**
 * Integration — the analytics repository against a real Docker Postgres,
 * running the same contract the in-memory double runs.
 *
 * This is what makes the double trustworthy. The upsert rules here are
 * asymmetric by design — first-touch visitor attribution must SURVIVE an
 * update while session attributes must be OVERWRITTEN by one, including being
 * cleared to null — and that asymmetry lives in a Prisma `upsert` payload where
 * it is invisible to any test that only exercises an array.
 *
 * Runs in CI: it needs Postgres but no Redis, BullMQ or HTTP.
 */
import { randomUUID } from 'node:crypto'
import { beforeAll, afterAll } from 'vitest'
import { prisma } from '@infra/database/prisma'
import { PrismaAnalyticsRepository } from './prisma-analytics.repository'
import { describeAnalyticsRepositoryContract } from './analytics-repository.contract'

async function emptyTables() {
  // Deletes, not TRUNCATE: rewriting the files of the tables took 2 s per test.
  await prisma.$transaction([
    prisma.analyticsEvent.deleteMany(),
    prisma.analyticsSession.deleteMany(),
    prisma.analyticsVisitor.deleteMany(),
    prisma.authenticationAudit.deleteMany(),
    prisma.user.deleteMany(),
  ])
}

beforeAll(async () => {
  await prisma.$connect()
})

afterAll(async () => {
  await emptyTables()
  await prisma.$disconnect()
})

describeAnalyticsRepositoryContract('Prisma + Postgres', {
  create: async () => {
    await emptyTables()
    return new PrismaAnalyticsRepository()
  },
  // `analytics_visitors.user_id` is a real foreign key to `users.public_id`, so
  // the row has to exist before anything can point at it.
  createLinkableUser: async () => {
    const user = await prisma.user.create({
      data: {
        name: 'Analytics Contract User',
        username: `analytics-contract-${randomUUID()}`,
        email: `analytics-contract-${randomUUID()}@example.com`,
        cpf: randomUUID().slice(0, 11),
        passwordHash: 'not-a-real-hash',
      },
    })

    return user.publicId
  },
})
