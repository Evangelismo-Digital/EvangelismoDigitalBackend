/** Users on Docker Postgres: the same contract as the double, plus what only the database enforces. */
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { isErr } from '@common/utils/result'
import { prisma } from '@infra/database/prisma'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { UserAlreadyExistsError } from '@modules/users/errors/user-already-exists-error'
import { usersPrismaErrorMapping } from './errors/users-prisma-error-mapping'
import { PrismaUsersRepository } from './prisma-users.repository'
import { describeUsersRepositoryContract } from './users-repository.contract'
import { UserRole } from './users-repository.interface'

const users = new PrismaUsersRepository(new PrismaErrorMapper(usersPrismaErrorMapping))
const empty = async () => {
  await prisma.authenticationAudit.deleteMany()
  await prisma.user.deleteMany()
}

afterAll(async () => {
  await empty()
  await prisma.$disconnect()
})

describeUsersRepositoryContract('Prisma + Postgres', async () => {
  await empty()
  return users
})

describe('two people with the same unique data', () => {
  beforeEach(empty)

  const maria = { name: 'Maria', email: 'm@example.com', username: 'maria', cpf: '1', passwordHash: 'h' }
  const other = { name: 'Outra', email: 'o@example.com', username: 'outra', cpf: '2', passwordHash: 'h' }

  it.each(['email', 'username', 'cpf'] as const)(
    'refuses a repeated %s, also when both arrive together',
    async (field) => {
      const results = await Promise.all([
        users.create({ ...maria, role: UserRole.DEFAULT }),
        users.create({ ...other, [field]: maria[field], role: UserRole.DEFAULT }),
      ])

      const refused = results.filter(isErr)
      expect(refused.map(({ error }) => error.constructor)).toEqual([UserAlreadyExistsError])
      expect(await prisma.user.count()).toBe(1)
    },
  )
})
