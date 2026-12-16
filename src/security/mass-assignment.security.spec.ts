import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from 'app'
import { prisma } from '@infra/database/prisma'
import { call, createUser, tokenFor, uniqueTag, validCpf } from './support'

/** OWASP API3:2023 Broken Object Property Level Authorization (mass assignment). */

function validRegistration() {
  const username = uniqueTag('reg')
  return {
    name: 'Pessoa Nova',
    username,
    email: `${username}@example.com`,
    cpf: validCpf(),
    password: 'Senha-Forte-123!',
  }
}

beforeAll(async () => {
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

describe('self-registration', () => {
  it('never grants a role, id or password hash sent in the body', async () => {
    const body = validRegistration()
    const response = await call({
      method: 'POST',
      url: '/users/register',
      payload: { ...body, role: 'ADMIN', id: 1, publicId: '00000000-0000-0000-0000-000000000000', passwordHash: 'x' },
    })

    expect(response.statusCode).toBe(201)
    const created = await prisma.user.findUniqueOrThrow({ where: { username: body.username } })
    expect(created.role).toBe('DEFAULT')
    expect(created.publicId).not.toBe('00000000-0000-0000-0000-000000000000')
    expect(created.passwordHash).not.toBe('x')
  })
})

describe('profile update', () => {
  it('ignores role, password hash and ids in the body', async () => {
    const member = await createUser('DEFAULT')

    await call({
      method: 'PATCH',
      url: '/users/me',
      token: tokenFor(member),
      payload: { name: 'Nome Novo', role: 'ADMIN', passwordHash: 'x', publicId: 'outro', id: 999 },
    })

    const after = await prisma.user.findUniqueOrThrow({ where: { id: member.id } })
    expect(after).toMatchObject({ role: 'DEFAULT', passwordHash: member.passwordHash, publicId: member.publicId })
  })
})
