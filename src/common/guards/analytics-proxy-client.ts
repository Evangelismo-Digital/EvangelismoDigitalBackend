import { isIP } from 'node:net'
import type { FastifyRequest } from 'fastify'
import { isFromAnalyticsProxy } from './verify-analytics-proxy.guard'

/**
 * Who the client is, for rate limits and analytics.
 *
 * Analytics requests reach the API through the site's server-side proxy, so
 * their connection address is the proxy's. That proxy proves itself with the
 * shared secret, and only then is its X-Forwarded-For believed: its first entry
 * is the visitor. Everyone else is identified by `request.ip`, which honours the
 * TRUST_PROXY policy and so cannot be chosen by the client.
 */
export function clientAddress(request: FastifyRequest): string {
  if (!isFromAnalyticsProxy(request)) return request.ip

  const forwarded = request.headers['x-forwarded-for']
  if (typeof forwarded !== 'string') return request.ip

  const visitor = forwarded.split(',')[0].trim()
  return isIP(visitor) ? visitor : request.ip
}
