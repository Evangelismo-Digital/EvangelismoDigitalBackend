import { Church, NearbyChurch } from '@modules/churches/repositories/churches-repository.interface'
import { PublicNearbyChurch, toPublicNearbyChurch } from '@modules/churches/presenters/projections/public-church'

type HTTPChurch = {
  publicId: string
  name: string
  denomination: string
  address: string
  phone: string | null
  email: string | null
  website: string | null
  lat: number
  lon: number
  geog: unknown
  createdAt: Date
  updatedAt: Date
}

/**
 * Identical to the domain projection, by definition: what this API exposes for
 * a nearby church IS what the domain permits to be disclosed. Aliased rather
 * than restated so the two cannot drift.
 */
type HTTPNearbyChurch = PublicNearbyChurch

export class ChurchPresenter {
  static toHTTP(church: Church): HTTPChurch
  static toHTTP(churches: Church[]): HTTPChurch[]
  static toHTTP(church: NearbyChurch | PublicNearbyChurch): HTTPNearbyChurch
  static toHTTP(churches: Array<NearbyChurch | PublicNearbyChurch>): HTTPNearbyChurch[]
  static toHTTP(
    input: Church | Church[] | NearbyChurch | PublicNearbyChurch | Array<NearbyChurch | PublicNearbyChurch>,
  ): HTTPChurch | HTTPChurch[] | HTTPNearbyChurch | HTTPNearbyChurch[] {
    if (Array.isArray(input)) {
      return input.map((c) => (isNearby(c) ? toHTTPNearby(c) : toHTTPChurch(c))) as HTTPChurch[] | HTTPNearbyChurch[]
    }

    return isNearby(input) ? toHTTPNearby(input) : toHTTPChurch(input)
  }
}

/** A nearby church is a church plus its two distance fields. */
function isNearby(input: Church | NearbyChurch | PublicNearbyChurch): input is NearbyChurch | PublicNearbyChurch {
  return 'distanceKm' in input && 'distanceMeters' in input
}

const toHTTPNearby = toPublicNearbyChurch

function toHTTPChurch(input: Church): HTTPChurch {
  return {
    publicId: input.publicId,
    name: input.name,
    denomination: input.denomination,
    address: input.address,
    phone: input.phone,
    email: input.email,
    website: input.website,
    lat: input.lat,
    lon: input.lon,
    geog: input.geog,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
  }
}
