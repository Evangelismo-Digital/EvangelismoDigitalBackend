import {
  ChurchesRepository,
  Church,
  ChurchAlreadyExists,
  CreateChurchInput,
  NearbyChurch,
  FindNearbyParams,
} from '@modules/churches/repositories/churches-repository.interface'
import { Result, ok, err } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { ChurchNotFoundError } from '@modules/churches/errors/church-not-found-error'
import { randomUUID } from 'node:crypto'
import { DEGREES_TO_RADIANS, EARTH_RADIUS_METERS, METERS_PER_KILOMETER } from '@common/constants/geo'

const DEFAULT_DENOMINATION = 'OTHER'

/** `lower(trim(...))` in the SQL. */
function normalizeText(value: string): string {
  return value.trim().toLowerCase()
}

function haversineMeters(userLat: number, userLon: number, churchLat: number, churchLon: number): number {
  const lat1 = userLat * DEGREES_TO_RADIANS
  const lat2 = churchLat * DEGREES_TO_RADIANS
  const deltaLat = (churchLat - userLat) * DEGREES_TO_RADIANS
  const deltaLon = (churchLon - userLon) * DEGREES_TO_RADIANS

  const halfChordSquared =
    Math.sin(deltaLat / 2) * Math.sin(deltaLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) * Math.sin(deltaLon / 2)
  const angularDistance = 2 * Math.atan2(Math.sqrt(halfChordSquared), Math.sqrt(1 - halfChordSquared))

  return EARTH_RADIUS_METERS * angularDistance
}

function toNearbyChurch(church: Church, userLat: number, userLon: number): NearbyChurch {
  const distanceMeters = haversineMeters(userLat, userLon, church.lat, church.lon)
  return {
    id: church.id,
    publicId: church.publicId,
    name: church.name,
    denomination: church.denomination,
    address: church.address,
    phone: church.phone,
    email: church.email,
    website: church.website,
    lat: church.lat,
    lon: church.lon,
    distanceMeters,
    distanceKm: distanceMeters / METERS_PER_KILOMETER,
  }
}

function normalizePublicMetadata(data: CreateChurchInput) {
  return {
    denomination: data.denomination ?? DEFAULT_DENOMINATION,
    phone: data.phone ?? null,
    email: data.email ?? null,
    website: data.website ?? null,
  }
}

function toStoredChurch(id: number, data: CreateChurchInput): Church {
  const now = new Date()

  return {
    id,
    publicId: randomUUID(),
    name: data.name,
    address: data.address,
    lat: data.lat,
    lon: data.lon,
    geog: null,
    createdAt: now,
    updatedAt: now,
    ...normalizePublicMetadata(data),
    sourceUrl: data.sourceUrl ?? null,
    sourceId: data.sourceId ?? null,
  }
}

export class InMemoryChurchesRepository implements ChurchesRepository {
  public items: Church[] = []

  async findNearest(params: FindNearbyParams): Promise<Result<NearbyChurch[], AppError>> {
    const { userLat, userLon, limit = 10 } = params
    const churchesWithDistance = this.items.map((church) => toNearbyChurch(church, userLat, userLon))

    // Nearest first, capped at `limit` — matching the Prisma implementation,
    // which applies no radius cut-off of its own.
    const nearest = churchesWithDistance.toSorted((a, b) => a.distanceMeters - b.distanceMeters).slice(0, limit)

    return ok(nearest)
  }

  /**
   * Mirrors the Prisma predicate: a duplicate requires BOTH `name` and
   * `address` to match (trimmed, case-insensitively), so national datasets can
   * hold identically named churches in different cities.
   */
  async findByParams(params: ChurchAlreadyExists): Promise<Result<Church | null, AppError>> {
    const church = this.items.find(
      (item) =>
        normalizeText(item.name) === normalizeText(params.name) &&
        normalizeText(item.address) === normalizeText(params.address),
    )

    return ok(church ?? null)
  }

  async findByName(name: string): Promise<Result<Church | null, AppError>> {
    const church = this.items.find((item) => normalizeText(item.name) === normalizeText(name))

    return ok(church ?? null)
  }

  async createChurch(data: CreateChurchInput): Promise<Result<Church, AppError>> {
    const church = toStoredChurch(this.items.length + 1, data)
    this.items.push(church)
    return ok(church)
  }

  async deleteChurchByPublicId(publicId: string): Promise<Result<Church, AppError>> {
    const churchIndex = this.items.findIndex((item) => item.publicId === publicId)

    if (churchIndex === -1) {
      return err(new ChurchNotFoundError())
    }

    const [deletedChurch] = this.items.splice(churchIndex, 1)
    return ok(deletedChurch)
  }
}
