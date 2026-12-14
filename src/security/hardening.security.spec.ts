import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from 'app'
import { env } from '@config/env/index'
import { call, createUser, tokenFor } from './support'

/** OWASP API8:2023 Security Misconfiguration — headers, CORS, errors, sizes. */

beforeAll(async () => {
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

describe('security headers', () => {
  it('lock the API down for browsers and say nothing about the stack', async () => {
    const response = await call({ method: 'GET', url: '/health' })

    expect(response.headers).toMatchObject({
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'SAMEORIGIN',
      'strict-transport-security': expect.stringMatching(/max-age=\d+/) as unknown,
      'content-security-policy': expect.stringContaining("default-src 'none'") as unknown,
    })
    expect(response.headers['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(response.headers).not.toHaveProperty('x-powered-by')
    expect(response.headers).not.toHaveProperty('server')
  })
})

describe('CORS', () => {
  it('lets only the site read responses with credentials', async () => {
    const allowed = await call({
      method: 'OPTIONS',
      url: '/auth/sessions',
      headers: { origin: env.FRONTEND_URL, 'access-control-request-method': 'POST' },
    })
    const foreign = await call({
      method: 'OPTIONS',
      url: '/auth/sessions',
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
    })

    expect(allowed.headers['access-control-allow-origin']).toBe(env.FRONTEND_URL)
    expect(foreign.headers['access-control-allow-origin']).not.toBe('https://evil.example')
    expect(foreign.headers['access-control-allow-origin']).not.toBe('*')
  })

  it('does not trust the "null" origin', async () => {
    const response = await call({
      method: 'OPTIONS',
      url: '/auth/sessions',
      headers: { origin: 'null', 'access-control-request-method': 'POST' },
    })

    expect(response.headers['access-control-allow-origin']).not.toBe('null')
  })
})

describe('errors', () => {
  it('answer malformed JSON with a 400 that leaks no stack or internals', async () => {
    const response = await call({
      method: 'POST',
      url: '/auth/sessions',
      payload: '{"login": ',
      headers: { 'content-type': 'application/json' },
    })

    expect(response.statusCode).toBe(400)
    expect(response.body).not.toMatch(/\bat \S+ \(|node_modules|prisma|\.ts:\d+/i)
  })

  it('answer an unknown route with a plain 404', async () => {
    const response = await call({ method: 'GET', url: '/.env' })

    expect(response.statusCode).toBe(404)
    expect(response.body).not.toMatch(/JWT_SECRET|DATABASE_URL/)
  })

  it('answer a wrong content type without a 500', async () => {
    const response = await call({
      method: 'POST',
      url: '/auth/sessions',
      payload: '<xml/>',
      headers: { 'content-type': 'application/xml' },
    })

    expect(response.statusCode).toBe(415)
  })
})

describe('request size', () => {
  it('refuses a body over the limit before parsing it', async () => {
    const response = await call({
      method: 'POST',
      url: '/auth/sessions',
      payload: { login: 'a'.repeat(2 * 1024 * 1024), password: 'x' },
    })

    expect(response.statusCode).toBe(413)
  })

  it('refuses a profile name longer than registration allows', async () => {
    const member = await createUser('DEFAULT')

    const response = await call({
      method: 'PATCH',
      url: '/users/me',
      token: tokenFor(member),
      payload: { name: 'N'.repeat(10_000) },
    })

    expect(response.statusCode).toBe(400)
  })
})
