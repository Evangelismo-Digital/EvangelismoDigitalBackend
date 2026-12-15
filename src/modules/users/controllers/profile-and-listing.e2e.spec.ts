import request from 'supertest'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from 'app'
import { prisma } from '@infra/database/prisma'

async function createUser(role: 'ADMIN' | 'DEFAULT') {
  const username = `pf${randomUUID().replaceAll('-', '').slice(0, 12)}`
  return prisma.user.create({
    data: {
      name: `Usuario ${username}`,
      username,
      email: `${username}@example.com`,
      cpf: randomUUID().replaceAll(/\D/g, '').padEnd(11, '0').slice(0, 11),
      passwordHash: 'x',
      role,
    },
  })
}

const tokenFor = (user: { publicId: string; role: 'ADMIN' | 'DEFAULT' }) =>
  app.jwt.sign({ sub: user.publicId, role: user.role })

beforeAll(async () => {
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

describe('GET /users/me', () => {
  it('answers with the caller’s own profile, without the password hash or internal id', async () => {
    const member = await createUser('DEFAULT')

    const response = await request(app.server)
      .get('/users/me')
      .set('Authorization', `Bearer ${tokenFor(member)}`)

    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({ publicId: member.publicId, email: member.email, role: 'DEFAULT' })
    expect(response.body).not.toHaveProperty('passwordHash')
    expect(response.body).not.toHaveProperty('id')
  })
})

describe('GET /users (ADMIN)', () => {
  it('lists every account, serialised through the presenter', async () => {
    const admin = await createUser('ADMIN')
    const member = await createUser('DEFAULT')

    const response = await request(app.server)
      .get('/users/')
      .set('Authorization', `Bearer ${tokenFor(admin)}`)

    expect(response.status).toBe(200)
    const listed = (response.body.users as Array<Record<string, unknown>>).find(
      (user) => user.publicId === member.publicId,
    )
    expect(listed).toMatchObject({ email: member.email, role: 'DEFAULT' })
    expect(listed).not.toHaveProperty('passwordHash')
  })
})
