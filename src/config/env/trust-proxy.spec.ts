import { describe, expect, it } from 'vitest'
import { parseTrustProxy } from './trust-proxy'

describe('parseTrustProxy', () => {
  it('trusts nobody by default: the TCP peer is the client', () => {
    expect(parseTrustProxy(undefined)).toBe(false)
    expect(parseTrustProxy('')).toBe(false)
    expect(parseTrustProxy('false')).toBe(false)
    expect(parseTrustProxy('  ')).toBe(false)
    expect(parseTrustProxy(' true ')).toBe(true)
  })

  it('reads a list of addresses, subnets or proxy-addr names, trimmed', () => {
    expect(parseTrustProxy(' loopback, uniquelocal ,10.0.0.0/8')).toEqual(['loopback', 'uniquelocal', '10.0.0.0/8'])
  })

  it('accepts "true" only as an explicit choice to trust every hop', () => {
    expect(parseTrustProxy('true')).toBe(true)
  })
})
