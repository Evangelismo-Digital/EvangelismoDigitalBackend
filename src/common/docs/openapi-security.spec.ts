import { describe, expect, it } from 'vitest'
import { BEARER_AUTH } from './openapi-security'

describe('BEARER_AUTH', () => {
  it('requires the bearerAuth scheme app.ts declares, with no scopes', () => {
    expect(BEARER_AUTH).toEqual([{ bearerAuth: [] }])
  })
})
