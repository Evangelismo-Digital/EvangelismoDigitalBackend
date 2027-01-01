/** Integration — the outbox repository against real Postgres (project `integration-repositories`). */
import { afterAll } from 'vitest'
import { prisma } from '@infra/database/prisma'
import { makeOutboxRepository } from '@infra/outbox/factories/make-outbox-repository'
import { describeOutboxRepositoryContract } from './outbox-repository.contract'

afterAll(async () => {
  await prisma.outboxEvent.deleteMany()
  await prisma.$disconnect()
})

describeOutboxRepositoryContract('Postgres', {
  create: async () => {
    await prisma.outboxEvent.deleteMany()
    return makeOutboxRepository()
  },
  arrange: async (publicId, fields) => {
    await prisma.outboxEvent.update({ where: { publicId }, data: fields })
  },
})
