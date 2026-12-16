import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from 'app'
import { env } from '@config/env/index'
import { call, freshIp } from './support'

/** OWASP API4:2023 Unrestricted Resource Consumption — brute force against the login. */

const LIMIT = env.HTTP_RATE_LIMIT_AUTH_SESSION_MAX
const wrongLogin = {
  method: 'POST',
  url: '/auth/sessions',
  payload: { login: 'alvo@example.com', password: 'chute-errado' },
} as const

beforeAll(async () => {
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

describe('login brute force', () => {
  it('is cut off once one client passes the limit', async () => {
    const ip = freshIp()
    for (let attempt = 0; attempt < LIMIT; attempt++) await call({ ...wrongLogin, ip })

    const blocked = await call({ ...wrongLogin, ip })

    expect(blocked.statusCode).toBe(429)
  })

  it('cannot be reset by the client inventing a new X-Forwarded-For on every attempt', async () => {
    const ip = freshIp()
    for (let attempt = 0; attempt < LIMIT; attempt++) {
      await call({ ...wrongLogin, ip, headers: { 'x-forwarded-for': freshIp() } })
    }

    const blocked = await call({ ...wrongLogin, ip, headers: { 'x-forwarded-for': freshIp() } })

    expect(blocked.statusCode).toBe(429)
  })
})
