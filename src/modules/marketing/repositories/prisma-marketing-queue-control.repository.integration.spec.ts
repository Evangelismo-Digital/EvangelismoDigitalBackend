/** The queue's pause switch against Docker Postgres: same contract as the double. */
import { afterAll } from 'vitest'
import { prisma } from '@infra/database/prisma'
import { PrismaMarketingQueueControlRepository } from './prisma-marketing-queue-control.repository'
import { describeMarketingQueueControlContract } from './marketing-queue-control-repository.contract'

const truncate = () => prisma.marketingQueueControl.deleteMany()

afterAll(async () => {
  await truncate()
  await prisma.$disconnect()
})

describeMarketingQueueControlContract('Prisma + Postgres', {
  create: async () => {
    await truncate()
    return new PrismaMarketingQueueControlRepository(prisma)
  },
  passTime: async (ms) => {
    await prisma.$executeRaw`
      UPDATE marketing_queue_control SET
        paused_until = paused_until - ${ms} * interval '1 millisecond',
        manually_paused_at = manually_paused_at - ${ms} * interval '1 millisecond'`
  },
})
