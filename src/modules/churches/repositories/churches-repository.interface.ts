import { Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'

export interface ChurchAlreadyExists {
  name: string
  address: string
}

export interface NearbyChurch {
  id: number
  publicId: string
  name: string
  denomination: string
  address: string | null
  phone: string | null
  email: string | null
  website: string | null
  lat: number
  lon: number
  distanceKm: number
  distanceMeters: number
}

export interface FindNearbyParams {
  userLat: number
  userLon: number
  limit?: number
  /**
   * Ceiling for the query itself, in milliseconds.
   *
   * Deliberately a number rather than a `Deadline`: this contract is consumed
   * by adapters that have no business knowing about the request budget, and the
   * caller has already reduced its remaining time to a single figure.
   */
  timeoutMs?: number
}

export interface Church {
  id: number
  publicId: string
  name: string
  denomination: string
  address: string
  phone: string | null
  email: string | null
  website: string | null
  sourceUrl: string | null
  sourceId: string | null
  lat: number
  lon: number
  geog?: unknown
  createdAt: Date
  updatedAt: Date
}

export interface CreateChurchInput {
  name: string
  denomination?: string
  address: string
  phone?: string | null
  email?: string | null
  website?: string | null
  sourceUrl?: string | null
  sourceId?: string | null
  lat: number
  lon: number
}

export interface ChurchesRepository {
  findNearest(params: FindNearbyParams): Promise<Result<NearbyChurch[], AppError>>
  findByParams(params: ChurchAlreadyExists): Promise<Result<Church | null, AppError>>
  findByName(name: string): Promise<Result<Church | null, AppError>>
  createChurch(data: CreateChurchInput): Promise<Result<Church, AppError>>
  deleteChurchByPublicId(publicId: string): Promise<Result<Church, AppError>>
}
