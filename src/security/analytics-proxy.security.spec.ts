import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from 'app'
import { call } from './support'

/** The analytics ingestion routes answer only the site's server-side proxy. */

beforeAll(async () => {
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

describe('analytics ingestion', () => {
  it.each([
    ['no proxy header', {}],
    ['a guessed secret', { 'x-analytics-proxy': 'guess' }],
    [
      'the secret with a different case',
      { 'x-analytics-proxy': 'TESTE-ANALYTICS-PROXY-SECRET-TESTE-ANALYTICS-PROXY-SECRET-123456' },
    ],
  ])('refuses a browser calling directly with %s', async (_, headers) => {
    const response = await call({ method: 'POST', url: '/analytics/session', payload: {}, headers })

    expect(response.statusCode).toBe(401)
    expect(response.headers).not.toHaveProperty('set-cookie')
  })
})
