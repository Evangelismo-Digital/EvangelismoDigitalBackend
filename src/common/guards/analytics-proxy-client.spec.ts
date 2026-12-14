import { describe, expect, it } from 'vitest'
import type { FastifyRequest } from 'fastify'
import { env } from '@config/env/index'
import { ANALYTICS_PROXY_HEADER } from './verify-analytics-proxy.guard'
import { clientAddress } from './analytics-proxy-client'

function request(headers: Record<string, string | string[]>, ip = '172.18.0.1') {
  return { ip, headers } as unknown as FastifyRequest
}

describe('clientAddress', () => {
  it('is the connection’s address for an ordinary request, whatever X-Forwarded-For claims', () => {
    expect(clientAddress(request({ 'x-forwarded-for': '203.0.113.9' }, '198.51.100.7'))).toBe('198.51.100.7')
  })

  it('is the visitor the site’s analytics proxy forwards, when the proxy secret is valid', () => {
    const headers = {
      [ANALYTICS_PROXY_HEADER]: env.ANALYTICS_PROXY_SECRET,
      'x-forwarded-for': ' 203.0.113.9 , 76.76.21.21',
    }

    expect(clientAddress(request(headers))).toBe('203.0.113.9')
  })

  it('ignores X-Forwarded-For sent with a wrong proxy secret', () => {
    const headers = { [ANALYTICS_PROXY_HEADER]: 'adivinhado', 'x-forwarded-for': '203.0.113.9' }

    expect(clientAddress(request(headers))).toBe('172.18.0.1')
  })

  it('falls back to the connection when the proxy forwards no valid address', () => {
    const secret = { [ANALYTICS_PROXY_HEADER]: env.ANALYTICS_PROXY_SECRET }

    expect(clientAddress(request(secret))).toBe('172.18.0.1')
    expect(clientAddress(request({ ...secret, 'x-forwarded-for': 'not-an-ip, 203.0.113.9' }))).toBe('172.18.0.1')
    expect(clientAddress(request({ ...secret, 'x-forwarded-for': ['203.0.113.9', '198.51.100.1'] }))).toBe('172.18.0.1')
  })
})
