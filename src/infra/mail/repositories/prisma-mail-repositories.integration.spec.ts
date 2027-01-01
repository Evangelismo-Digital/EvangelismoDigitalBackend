/** Integration — the pause of each channel and the suppressed addresses, against real Postgres. */
import { afterAll } from 'vitest'
import { prisma } from '@infra/database/prisma'
import { describeEmailSuppressionContract, describeMailChannelControlContract } from './mail-repositories.contract'
import { PrismaEmailSuppressionRepository } from './prisma-email-suppression.repository'
import { PrismaMailChannelControlRepository } from './prisma-mail-channel-control.repository'

afterAll(async () => {
  await prisma.mailChannelControl.deleteMany()
  await prisma.emailSuppression.deleteMany()
  await prisma.$disconnect()
})

describeMailChannelControlContract('Postgres', async () => {
  await prisma.mailChannelControl.deleteMany()
  return new PrismaMailChannelControlRepository()
})
describeEmailSuppressionContract('Postgres', async () => {
  await prisma.emailSuppression.deleteMany()
  return new PrismaEmailSuppressionRepository()
})
