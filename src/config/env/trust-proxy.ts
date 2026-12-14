import type { FastifyServerOptions } from 'fastify'

/**
 * Fastify's `trustProxy` from the TRUST_PROXY env var: which peers may tell us,
 * through X-Forwarded-For, who the client is.
 *
 * Trusting every peer (`true`) let any client pick its own address by sending
 * the header, which reset every IP-keyed rate limit on each request. The default
 * trusts nobody; production names its reverse proxy (`loopback,uniquelocal` for
 * a proxy reaching the container over the Docker bridge). Values follow
 * @fastify/proxy-addr: addresses, CIDRs and the names `loopback`,
 * `linklocal`, `uniquelocal`.
 */
const FIXED: ReadonlyMap<string, boolean> = new Map([
  ['', false],
  ['false', false],
  ['true', true],
])

export function parseTrustProxy(value: string | undefined): FastifyServerOptions['trustProxy'] {
  const trimmed = value?.trim() ?? ''
  const fixed = FIXED.get(trimmed)
  if (fixed !== undefined) return fixed
  return trimmed.split(',').map((entry) => entry.trim())
}
