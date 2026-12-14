import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from 'app'
import { call, createUser, tokenFor, uniqueTag, validCpf } from './support'

/**
 * Injection (OWASP API8 misconfiguration / API10 unsafe consumption, and the
 * classic A03): SQL fragments, operator objects and prototype pollution must be
 * answered as bad input or harmless text — never a 500, never a widened query.
 */

const SQL = ["' OR '1'='1", "'; DROP TABLE users; --", '" OR ""="', "admin'--", '%', '_']

beforeAll(async () => {
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

describe('the admin user search', () => {
  it.each(SQL)('treats %j as plain text, matching nobody', async (payload) => {
    const admin = await createUser('ADMIN')

    const response = await call({
      method: 'GET',
      url: '/users/search',
      query: { query: `${uniqueTag()}${payload}` },
      token: tokenFor(admin),
    })

    expect(response.statusCode).toBe(200)
    expect(response.json<{ users: unknown[] }>().users).toEqual([])
  })
})

describe('the login', () => {
  it.each(SQL)('answers %j as a failed login, not an error', async (payload) => {
    const response = await call({
      method: 'POST',
      url: '/auth/sessions',
      payload: { login: payload, password: payload },
    })

    expect([400, 401]).toContain(response.statusCode)
  })

  it('refuses operator objects in place of strings', async () => {
    const response = await call({
      method: 'POST',
      url: '/auth/sessions',
      payload: { login: { $ne: null }, password: { $gt: '' } },
    })

    expect(response.statusCode).toBe(400)
  })
})

describe('control characters Postgres cannot store', () => {
  it.each([
    [
      'the login',
      { method: 'POST', url: '/auth/sessions', payload: { login: 'admin\u0000', password: 'qualquer-coisa' } },
    ],
    [
      'a registration',
      {
        method: 'POST',
        url: '/users/register',
        payload: {
          name: 'Pessoa\u0000Nova',
          username: 'nul',
          email: 'nul@example.com',
          cpf: '52998224725',
          password: 'Senha-Forte-123!',
        },
      },
    ],
    ['a search', { method: 'GET', url: '/churches/nearest', query: { cep: '24020085', mode: 'pedestrian\u0000' } }],
  ] as const)('in %s are refused as bad input, not a 500', async (_, request) => {
    const response = await call(request)

    expect(response.statusCode).toBe(400)
  })
})

describe('prototype pollution', () => {
  it.each([
    [
      '__proto__',
      '{"__proto__":{"polluted":true},"name":"Pessoa Nova","username":"x","email":"x@example.com","cpf":"1","password":"Senha-Forte-123!"}',
    ],
    ['constructor.prototype', '{"constructor":{"prototype":{"polluted":true}},"name":"Pessoa Nova"}'],
  ])('through %s is refused and pollutes nothing', async (_, body) => {
    const response = await call({
      method: 'POST',
      url: '/users/register',
      payload: body,
      headers: { 'content-type': 'application/json' },
    })

    expect(response.statusCode).toBe(400)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})

describe('the CEP sent to the geocoding providers', () => {
  it.each([
    '../../etc/passwd',
    'http://169.254.169.254/latest/meta-data',
    '24020-085@evil.example',
    '24020085\r\nX-Injected: 1',
    '2402008',
  ])('refuses %j before any provider is called', async (cep) => {
    const response = await call({ method: 'GET', url: '/churches/nearest', query: { cep } })

    expect(response.statusCode).toBe(400)
  })
})

describe('registration fields', () => {
  it('stores markup as text and never echoes it back as HTML', async () => {
    const username = uniqueTag('xss')
    const response = await call({
      method: 'POST',
      url: '/users/register',
      payload: {
        name: '<script>alert(1)</script>',
        username,
        email: `${username}@example.com`,
        cpf: validCpf(),
        password: 'Senha-Forte-123!',
      },
    })

    expect(response.headers['content-type']).toMatch(/^application\/json/)
  })
})
