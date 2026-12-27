/** Login records on Docker Postgres: the same contract as the double. */
import { afterAll } from 'vitest'
import { prisma } from '@infra/database/prisma'
import { describeAuthenticationAuditContract } from './authentication-audit-repository.contract'
import { PrismaAuthenticationAuditRepository } from './prisma-authentication-audit.repository'

const empty = () => prisma.authenticationAudit.deleteMany()

afterAll(async () => {
  await empty()
  await prisma.$disconnect()
})

describeAuthenticationAuditContract('Prisma + Postgres', {
  create: async () => {
    await empty()
    return new PrismaAuthenticationAuditRepository()
  },
  date: async (id, createdAt) => {
    await prisma.authenticationAudit.update({ where: { id }, data: { createdAt } })
  },
  ids: async () => (await prisma.authenticationAudit.findMany()).map(({ id }) => id),
})
