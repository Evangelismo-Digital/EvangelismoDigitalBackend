import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from 'app'
import { call } from './support'

/**
 * The OpenAPI document is what ZAP and Schemathesis attack from: if it fails,
 * the black-box scans silently test nothing. It used to answer 500 (the health
 * route's plain JSON schema broke the Zod transform), echoing the schema back.
 */

beforeAll(async () => {
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

describe('the API reference (outside production)', () => {
  it('serves the OpenAPI document with every route group', async () => {
    const response = await call({ method: 'GET', url: '/docs/openapi.json' })

    expect(response.statusCode).toBe(200)
    const paths = Object.keys(response.json<{ paths: Record<string, unknown> }>().paths)
    expect(paths).toEqual(
      expect.arrayContaining([
        '/health',
        '/auth/sessions',
        '/users/me',
        '/churches/nearest',
        '/analytics/session',
      ]) as unknown,
    )
  })
})
