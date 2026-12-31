import request from 'supertest'
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from 'app'
import { prisma } from '@infra/database/prisma'

/** A name and a position no other church has (duplicates are refused by either). */
function uniqueChurch() {
  const tag = randomUUID().replaceAll('-', '').slice(0, 10)
  return {
    name: `Igreja ${tag}`,
    address: `Rua ${tag}, 100 - Centro, Niterói - RJ`,
    lat: -22.9 + randomInt(0, 1_000_000) / 10_000_000,
    lon: -43.1 + randomInt(0, 1_000_000) / 10_000_000,
  }
}

async function createUser(role: 'ADMIN' | 'DEFAULT') {
  const username = `ch${randomUUID().replaceAll('-', '').slice(0, 12)}`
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

describe('church administration (create, find by name, delete)', () => {
  it('creates a church with denomination and optional contact metadata while preserving casing', async () => {
    const admin = await createUser('ADMIN')
    const church = {
      ...uniqueChurch(),
      denomination: 'ipb',
      phone: '(21) 3333-4444',
      email: 'Contato@Igreja.org.br',
      website: 'https://igreja.org.br',
    }

    const created = await request(app.server)
      .post('/churches/create')
      .set('Authorization', `Bearer ${tokenFor(admin)}`)
      .send(church)

    expect(created.status).toBe(201)
    expect(created.body.church).toMatchObject({
      name: church.name,
      denomination: 'IPB',
      address: church.address,
      phone: '2133334444',
      email: 'contato@igreja.org.br',
      website: 'https://igreja.org.br',
    })
    expect(created.body.church).not.toHaveProperty('sourceUrl')
    expect(created.body.church).not.toHaveProperty('sourceId')
  })

  it('lets any signed-in member find a church’s public id by its name, case-insensitively', async () => {
    const admin = await createUser('ADMIN')
    const member = await createUser('DEFAULT')
    const church = uniqueChurch()
    const created = await request(app.server)
      .post('/churches/create')
      .set('Authorization', `Bearer ${tokenFor(admin)}`)
      .send(church)

    const response = await request(app.server)
      .post('/churches/find-church-publicId-by-name')
      .set('Authorization', `Bearer ${tokenFor(member)}`)
      .send({ name: church.name.toUpperCase() })

    expect(created.status).toBe(201)
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ publicId: created.body.church.publicId })
  })

  it('answers 404 for a name no church has', async () => {
    const member = await createUser('DEFAULT')

    const response = await request(app.server)
      .post('/churches/find-church-publicId-by-name')
      .set('Authorization', `Bearer ${tokenFor(member)}`)
      .send({ name: `Igreja inexistente ${randomUUID()}` })

    expect(response.status).toBe(404)
  })

  it('lets an admin delete a church, which is then gone', async () => {
    const admin = await createUser('ADMIN')
    const created = await request(app.server)
      .post('/churches/create')
      .set('Authorization', `Bearer ${tokenFor(admin)}`)
      .send(uniqueChurch())
    const { publicId } = created.body.church as { publicId: string }

    const response = await request(app.server)
      .delete('/churches/delete')
      .set('Authorization', `Bearer ${tokenFor(admin)}`)
      .send({ publicId })

    expect(response.status).toBe(200)
    expect(response.body.church).toMatchObject({ publicId })
    expect(await prisma.church.findUnique({ where: { publicId } })).toBeNull()
  })

  it('answers 404 when deleting a church that does not exist', async () => {
    const admin = await createUser('ADMIN')

    const response = await request(app.server)
      .delete('/churches/delete')
      .set('Authorization', `Bearer ${tokenFor(admin)}`)
      .send({ publicId: randomUUID() })

    expect(response.status).toBe(404)
  })
})
