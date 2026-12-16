import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from 'app'
import { prisma } from '@infra/database/prisma'
import { call, createUser, tokenFor } from './support'

/**
 * OWASP API1:2023 Broken Object Level Authorization and API5:2023 Broken
 * Function Level Authorization: every admin route, tried as nobody and as a
 * plain member, and every route that names another account.
 */

const ADMIN_ROUTES = [
  { method: 'GET', url: '/users/' },
  { method: 'GET', url: '/users/search?query=a' },
  { method: 'GET', url: '/users/00000000-0000-0000-0000-000000000000' },
  { method: 'PATCH', url: '/users/00000000-0000-0000-0000-000000000000', payload: { name: 'Invasor' } },
  { method: 'DELETE', url: '/users/00000000-0000-0000-0000-000000000000' },
  { method: 'POST', url: '/users/register/admin', payload: {} },
  { method: 'POST', url: '/churches/create', payload: {} },
  { method: 'DELETE', url: '/churches/delete', payload: {} },
] as const

beforeAll(async () => {
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

describe.each(ADMIN_ROUTES)('$method $url', (route) => {
  it('refuses an anonymous caller', async () => {
    expect((await call(route)).statusCode).toBe(401)
  })

  it('refuses a member (not an admin)', async () => {
    const member = await createUser('DEFAULT')

    expect((await call({ ...route, token: tokenFor(member) })).statusCode).toBe(403)
  })
})

describe('another member’s account', () => {
  it('cannot be read, changed or deleted by a member', async () => {
    const attacker = await createUser('DEFAULT')
    const victim = await createUser('DEFAULT')
    const token = tokenFor(attacker)

    const read = await call({ method: 'GET', url: `/users/${victim.publicId}`, token })
    const change = await call({
      method: 'PATCH',
      url: `/users/${victim.publicId}`,
      token,
      payload: { name: 'Conta invadida' },
    })
    const remove = await call({ method: 'DELETE', url: `/users/${victim.publicId}`, token })

    expect([read.statusCode, change.statusCode, remove.statusCode]).toEqual([403, 403, 403])
    const after = await prisma.user.findUniqueOrThrow({ where: { publicId: victim.publicId } })
    expect(after.name).toBe(victim.name)
  })

  it('stays out of reach through /me: the token, not the body, says whose account it is', async () => {
    const attacker = await createUser('DEFAULT')
    const victim = await createUser('DEFAULT')

    await call({
      method: 'PATCH',
      url: '/users/me',
      token: tokenFor(attacker),
      payload: { name: 'Nome trocado', publicId: victim.publicId },
    })

    const after = await prisma.user.findUniqueOrThrow({ where: { publicId: victim.publicId } })
    expect(after.name).toBe(victim.name)
  })
})

describe('a demoted admin', () => {
  it('loses admin access at once, even with a token issued before the demotion', async () => {
    const admin = await createUser('ADMIN')
    const token = tokenFor(admin)
    await prisma.user.update({ where: { id: admin.id }, data: { role: 'DEFAULT' } })

    const response = await call({ method: 'GET', url: '/users/', token })

    expect(response.statusCode).toBe(403)
  })
})
