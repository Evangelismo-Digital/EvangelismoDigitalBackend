import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from 'app'
import { KNOWN_CREDENTIAL, b64url, call, createUser, tokenFor } from './support'

/** OWASP API2:2023 Broken Authentication — what a forged or stale token gets. */

const PROTECTED = { method: 'GET', url: '/users/me' } as const

beforeAll(async () => {
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

describe('a request to a protected route', () => {
  it('is refused without a token, with a generic message', async () => {
    const response = await call(PROTECTED)

    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({ message: expect.any(String) as unknown })
  })

  it.each([
    ['garbage', 'not-a-jwt'],
    ['an empty bearer', ''],
    ['three empty segments', '..'],
    ['a JSON body instead of a token', '{"sub":"x"}'],
  ])('is refused with %s as the token', async (_, token) => {
    const response = await call({ ...PROTECTED, headers: { authorization: `Bearer ${token}` } })

    expect(response.statusCode).toBe(401)
  })

  it('is refused with an unsigned token (alg "none")', async () => {
    const admin = await createUser('ADMIN')
    const unsigned = `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({ sub: admin.publicId, role: 'ADMIN' })}.`

    const response = await call({ ...PROTECTED, headers: { authorization: `Bearer ${unsigned}` } })

    expect(response.statusCode).toBe(401)
  })

  it('is refused with a token signed by another key', async () => {
    const admin = await createUser('ADMIN')
    const header = b64url({ alg: 'HS256', typ: 'JWT' })
    const payload = b64url({ sub: admin.publicId, role: 'ADMIN', iat: Math.floor(Date.now() / 1000) })
    const signature = createHmac('sha256', 'a-guessed-secret').update(`${header}.${payload}`).digest('base64url')

    const response = await call({
      ...PROTECTED,
      headers: { authorization: `Bearer ${header}.${payload}.${signature}` },
    })

    expect(response.statusCode).toBe(401)
  })

  it('is refused when a valid token is edited to claim ADMIN', async () => {
    const user = await createUser('DEFAULT')
    const [header, , signature] = tokenFor(user).split('.')
    const forged = `${header}.${b64url({ sub: user.publicId, role: 'ADMIN', iat: Math.floor(Date.now() / 1000) })}.${signature}`

    const response = await call({ method: 'GET', url: '/users/', headers: { authorization: `Bearer ${forged}` } })

    expect(response.statusCode).toBe(401)
  })

  it('is refused with an expired token', async () => {
    const user = await createUser('DEFAULT')
    const expired = tokenFor(user, { expiresIn: -10 })

    const response = await call({ ...PROTECTED, token: expired })

    expect(response.statusCode).toBe(401)
  })

  it('is refused with the token in the query string instead of the header', async () => {
    const user = await createUser('DEFAULT')

    const response = await call({ method: 'GET', url: `/users/me?token=${tokenFor(user)}` })

    expect(response.statusCode).toBe(401)
  })
})

describe('the login', () => {
  it('answers a wrong password and an unknown account the same way (no account enumeration)', async () => {
    const user = await createUser('DEFAULT')

    const wrongPassword = await call({
      method: 'POST',
      url: '/auth/sessions',
      payload: { login: user.email, password: 'senha-errada-1' },
    })
    const unknown = await call({
      method: 'POST',
      url: '/auth/sessions',
      payload: { login: 'ninguem-aqui@example.com', password: 'senha-errada-1' },
    })

    expect(wrongPassword.statusCode).toBe(401)
    expect(unknown.statusCode).toBe(401)
    expect(wrongPassword.json()).toEqual(unknown.json())
  })

  it('issues a token that expires', async () => {
    const user = await createUser('DEFAULT')

    const response = await call({
      method: 'POST',
      url: '/auth/sessions',
      payload: { login: user.email, password: 'Senha-Forte-123!' },
    })

    expect(response.statusCode).toBe(200)
    const { token } = response.json<{ token: string }>()
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as { exp?: number; iat: number }
    expect(claims.exp).toBeGreaterThan(claims.iat)
    expect(claims.exp! - claims.iat).toBeLessThanOrEqual(24 * 60 * 60)
  })
})

describe('a token whose account is gone', () => {
  it('no longer reaches the account', async () => {
    const user = await createUser('DEFAULT')
    const token = tokenFor(user)
    await call({ method: 'DELETE', url: '/users/me', token })

    const response = await call({ ...PROTECTED, token })

    expect([401, 404]).toContain(response.statusCode)
  })
})
