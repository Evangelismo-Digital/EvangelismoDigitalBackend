import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from 'app'
import { randomBytes } from 'node:crypto'
import { prisma } from '@infra/database/prisma'
import { hashResetToken } from '@modules/auth/helpers/token-hash'
import { call, createUser, tokenFor } from './support'

/** Gives the user a reset link, as forgot-password would (only the hash is stored). */
async function issueResetLink(userId: number) {
  const raw = randomBytes(32).toString('hex')
  await prisma.user.update({
    where: { id: userId },
    data: { token: hashResetToken(raw), tokenExpiresAt: new Date(Date.now() + 15 * 60_000) },
  })
  return raw
}

const reset = (token: string, password = 'Nova-Senha-123!') =>
  call({ method: 'PATCH', url: '/auth/reset-password', payload: { token, password } })

/** Account recovery: no enumeration, no guessable or reusable tokens. */

beforeAll(async () => {
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

describe('forgot password', () => {
  it('answers a known and an unknown email identically', async () => {
    const user = await createUser('DEFAULT')

    const known = await call({ method: 'POST', url: '/auth/forgot-password', payload: { email: user.email } })
    const unknown = await call({
      method: 'POST',
      url: '/auth/forgot-password',
      payload: { email: 'ninguem-aqui@example.com' },
    })

    expect(known.statusCode).toBe(200)
    expect(unknown.statusCode).toBe(200)
    expect(known.json()).toEqual(unknown.json())
  })
})

describe('reset password', () => {
  it.each([
    ['an invented token', 'a'.repeat(64)],
    ['an empty token', ''],
    ['a SQL fragment', "' OR '1'='1"],
  ])('refuses %s without an error', async (_, token) => {
    const response = await call({
      method: 'PATCH',
      url: '/auth/reset-password',
      payload: { token, password: 'Nova-Senha-123!' },
    })

    expect([400, 401, 404]).toContain(response.statusCode)
  })
})

describe('a reset link', () => {
  it('works once', async () => {
    const user = await createUser('DEFAULT')
    const link = await issueResetLink(user.id)

    expect((await reset(link)).statusCode).toBe(200)
    expect([400, 401, 404]).toContain((await reset(link, 'Outra-Senha-456!')).statusCode)
  })

  it('signs out every session opened before the reset', async () => {
    const user = await createUser('DEFAULT')
    const stolenToken = tokenFor(user)
    await reset(await issueResetLink(user.id))

    const response = await call({ method: 'GET', url: '/users/me', token: stolenToken })

    expect(response.statusCode).toBe(401)
  })
})
