import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from 'app'
import { prisma } from '@infra/database/prisma'
import { KNOWN_CREDENTIAL, call, createUser } from './support'

/**
 * Found by the black-box scans: DELETE /users/me answered 500 for any account
 * that had ever logged in — the very accounts that can call it.
 */

beforeAll(async () => {
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

describe('deleting one’s own account', () => {
  it('works for an account that has logged in, and the account is gone', async () => {
    const user = await createUser('DEFAULT')
    const login = await call({
      method: 'POST',
      url: '/auth/sessions',
      payload: { login: user.email, password: KNOWN_CREDENTIAL },
    })
    const { token } = login.json<{ token: string }>()

    const response = await call({ method: 'DELETE', url: '/users/me', token })

    expect(response.statusCode).toBeLessThan(300)
    expect(await prisma.user.findUnique({ where: { id: user.id } })).toBeNull()
  })

  it('keeps the login audit trail, no longer linked to anyone', async () => {
    const user = await createUser('DEFAULT')
    const login = await call({
      method: 'POST',
      url: '/auth/sessions',
      payload: { login: user.email, password: KNOWN_CREDENTIAL },
    })
    const audits = await prisma.authenticationAudit.findMany({ where: { userId: user.id } })

    await call({ method: 'DELETE', url: '/users/me', token: login.json<{ token: string }>().token })

    const after = await prisma.authenticationAudit.findMany({ where: { id: { in: audits.map((audit) => audit.id) } } })
    expect(audits.length).toBeGreaterThan(0)
    expect(after.map((audit) => audit.userId)).toEqual(audits.map(() => null))
  })
})
