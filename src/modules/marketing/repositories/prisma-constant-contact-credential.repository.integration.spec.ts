/**
 * Integration — the credential store's compare-and-swap against Docker Postgres:
 * the primary key refuses a second first-insert, and the conditional UPDATE lets
 * one of two concurrent rotations through.
 */
import { beforeAll, afterAll } from 'vitest'
import { prisma } from '@infra/database/prisma'
import { PrismaConstantContactCredentialRepository } from './prisma-constant-contact-credential.repository'
import { describeConstantContactCredentialRepositoryContract } from './constant-contact-credential-repository.contract'

async function truncate() {
  await prisma.constantContactCredential.deleteMany()
}

beforeAll(async () => {
  await prisma.$connect()
})

afterAll(async () => {
  await truncate()
  await prisma.$disconnect()
})

describeConstantContactCredentialRepositoryContract('Prisma + Postgres', {
  create: async () => {
    await truncate()
    return new PrismaConstantContactCredentialRepository(prisma)
  },
})
