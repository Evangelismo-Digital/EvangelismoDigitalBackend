import { RouteDistanceResult } from '@infra/providers/interfaces/church-routing-provider.interface'
import { ProviderFailureError } from '@common/errors/infrastructure/provider-failure-error'
import {
  UPSTREAM_STATUS,
  UPSTREAM_SUCCESS_MIN,
  UPSTREAM_SUCCESS_MAX_EXCLUSIVE,
} from '@common/constants/upstream-http-status'

/**
 * What every matrix-based routing provider does with its answer, once the
 * vendor-specific envelope has been unwrapped.
 *
 * Geoapify and OpenRouteService disagree on the request and response shapes but
 * agree on what the answer means: a 404 is "nothing reachable", a missing entry
 * is "this destination is unreachable", and the caller zips the result against
 * its church list, so it must always have one row per destination.
 */

/**
 * A 404 is a real answer for a matrix ("nothing reachable"), not a transport
 * failure, so axios must not throw on it.
 */
export function acceptsMatrixStatus(status: number): boolean {
  return (
    (status >= UPSTREAM_SUCCESS_MIN && status < UPSTREAM_SUCCESS_MAX_EXCLUSIVE) || status === UPSTREAM_STATUS.NOT_FOUND
  )
}

/** Every destination marked unreachable. */
export function allUnreachable(destinationCount: number): RouteDistanceResult[] {
  return Array.from({ length: destinationCount }, () => ({ distance: null, status: UPSTREAM_STATUS.NOT_FOUND }))
}

/**
 * One result per destination. A missing or null distance is an unreachable church;
 * anything else that is not a distance means the answer cannot be trusted, and
 * throws so the next provider is asked (ROUTING-01).
 */
export function readMatrixRow(status: number, row: unknown, destinationCount: number): RouteDistanceResult[] {
  if (status === UPSTREAM_STATUS.NOT_FOUND) return allUnreachable(destinationCount)
  if (!Array.isArray(row)) throw new ProviderFailureError(new Error('Matrix answer without a distance row'))

  return Array.from({ length: destinationCount }, (_, index) => ({ distance: readDistance(row[index]), status: 0 }))
}

function readDistance(value: unknown): number | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'number') throw new ProviderFailureError(new Error('Matrix answer with an unreadable distance'))

  return value
}
