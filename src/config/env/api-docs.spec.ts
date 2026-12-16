import { describe, expect, it } from 'vitest'
import { shouldServeApiDocs } from './api-docs'

describe('shouldServeApiDocs', () => {
  it('serves /docs everywhere but production by default', () => {
    expect(shouldServeApiDocs({ nodeEnv: 'development' })).toBe(true)
    expect(shouldServeApiDocs({ nodeEnv: 'test' })).toBe(true)
    expect(shouldServeApiDocs({ nodeEnv: 'staging' })).toBe(true)
    expect(shouldServeApiDocs({ nodeEnv: 'production' })).toBe(false)
  })

  it('follows an explicit API_DOCS_ENABLED in any environment', () => {
    expect(shouldServeApiDocs({ nodeEnv: 'production', flag: 'true' })).toBe(true)
    expect(shouldServeApiDocs({ nodeEnv: 'development', flag: 'false' })).toBe(false)
  })
})
