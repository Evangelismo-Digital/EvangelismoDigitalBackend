import { createHash } from 'node:crypto'
import { access, readFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Pool, PoolClient } from 'pg'
import { DEGREES_TO_RADIANS, EARTH_RADIUS_METERS } from '@common/constants/geo'

/** Fixed RFC 9562 namespace UUID for deterministic seeded church publicIds. */
const CHURCH_UUID_NAMESPACE = '6f4d8c3a-2b7e-4a91-8e5d-1c3b5a7f9024'
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DUPLICATE_PROXIMITY_METERS = 75
const SAME_DENOM_PROXIMITY_METERS = 25
const UPSERT_BATCH_SIZE = 250

const BRAZIL_BOUNDS = {
  minLat: -34,
  maxLat: 6,
  minLon: -74,
  maxLon: -34,
} as const

const PRIMARY_SEED_FILES = [
  'ipb.json',
  'cbn.json',
  'uiecb.json',
  'cieadespel.json',
  'holiness.json',
  'ad-belem.json',
] as const
const FALLBACK_SEED_FILE = 'manual.json'

const SEED_ADVISORY_LOCK_KEY = '782341905123'

const PRUNE_STALE_CATALOG_SQL = `
  DELETE FROM churches
  WHERE source_id IS NOT NULL
    AND NOT (public_id = ANY($1::text[]))
`

const UPSERT_BATCH_SQL = `
  WITH incoming AS (
    SELECT *
    FROM jsonb_to_recordset($1::jsonb) AS r(
      "publicId" TEXT, "name" TEXT, "denomination" TEXT, "address" TEXT,
      "phone" TEXT, "email" TEXT, "website" TEXT, "sourceUrl" TEXT,
      "sourceId" TEXT, "lat" DOUBLE PRECISION, "lon" DOUBLE PRECISION
    )
  ),
  eligible AS (
    SELECT i.*
    FROM incoming i
    WHERE NOT EXISTS (
      SELECT 1
      FROM churches existing
      WHERE existing.public_id <> i."publicId"
        AND (
          (lower(trim(existing.name)) = lower(trim(i."name"))
            AND lower(trim(existing.address)) = lower(trim(i."address")))
          OR (i."sourceId" IS NOT NULL
            AND existing.denomination = i."denomination"
            AND existing.source_id = i."sourceId")
        )
    )
  ),
  upserted AS (
    INSERT INTO churches (
      public_id, name, denomination, address, phone, email, website,
      source_url, source_id, lat, lon, geog, created_at, updated_at
    )
    SELECT
      e."publicId", e."name", e."denomination", e."address",
      e."phone", e."email", e."website", e."sourceUrl", e."sourceId",
      e."lat", e."lon",
      ST_SetSRID(ST_MakePoint(e."lon", e."lat"), 4326)::geography,
      NOW(), NOW()
    FROM eligible e
    ON CONFLICT (public_id) DO UPDATE SET
      name = EXCLUDED.name,
      denomination = EXCLUDED.denomination,
      address = EXCLUDED.address,
      phone = EXCLUDED.phone,
      email = EXCLUDED.email,
      website = EXCLUDED.website,
      source_url = EXCLUDED.source_url,
      source_id = EXCLUDED.source_id,
      lat = EXCLUDED.lat,
      lon = EXCLUDED.lon,
      geog = EXCLUDED.geog,
      updated_at = NOW()
    RETURNING (xmax = 0) AS inserted
  )
  SELECT
    COUNT(*) FILTER (WHERE inserted)::int AS inserted,
    COUNT(*) FILTER (WHERE NOT inserted)::int AS updated
  FROM upserted
`

export interface ChurchSeedRecord {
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
}

export interface SeedUpsertStats {
  total: number
  inserted: number
  updated: number
  skipped: number
}

interface ValidationSets {
  publicIds: Set<string>
  nameAddresses: Set<string>
  sourceKeys: Set<string>
}

function normalizeKey(value: string): string {
  return value
    .normalize('NFD')
    .replaceAll(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replaceAll(/\s+/g, ' ')
}

function nameAddressKey(record: Pick<ChurchSeedRecord, 'name' | 'address'>): string {
  return `${normalizeKey(record.name)}::${normalizeKey(record.address)}`
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rLat1 = lat1 * DEGREES_TO_RADIANS
  const rLat2 = lat2 * DEGREES_TO_RADIANS
  const dLat = (lat2 - lat1) * DEGREES_TO_RADIANS
  const dLon = (lon2 - lon1) * DEGREES_TO_RADIANS
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon / 2) ** 2
  return EARTH_RADIUS_METERS * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

/** Deterministic RFC 9562 UUIDv8 (SHA-256) derived from denomination and sourceId. */
export function deterministicChurchPublicId(denomination: string, sourceId: string): string {
  const nsBytes = Buffer.from(CHURCH_UUID_NAMESPACE.replaceAll('-', ''), 'hex')
  const nameBytes = Buffer.from(`${denomination.trim().toUpperCase()}:${sourceId.trim()}`, 'utf8')
  const hash = createHash('sha256').update(nsBytes).update(nameBytes).digest()

  hash[6] = (hash[6] & 0x0f) | 0x80
  hash[8] = (hash[8] & 0x3f) | 0x80

  const hex = hash.subarray(0, 16).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export function isWithinBrazilBounds(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat > BRAZIL_BOUNDS.minLat &&
    lat < BRAZIL_BOUNDS.maxLat &&
    lon > BRAZIL_BOUNDS.minLon &&
    lon < BRAZIL_BOUNDS.maxLon
  )
}

function isNearbyPrimaryDuplicate(candidate: ChurchSeedRecord, existing: readonly ChurchSeedRecord[]): boolean {
  return existing.some(
    (item) =>
      item.denomination === candidate.denomination &&
      haversineMeters(candidate.lat, candidate.lon, item.lat, item.lon) <= SAME_DENOM_PROXIMITY_METERS,
  )
}

function isNearbyFallbackDuplicate(candidate: ChurchSeedRecord, existing: readonly ChurchSeedRecord[]): boolean {
  return existing.some(
    (item) => haversineMeters(candidate.lat, candidate.lon, item.lat, item.lon) <= DUPLICATE_PROXIMITY_METERS,
  )
}

function appendUniqueRecords(
  target: ChurchSeedRecord[],
  records: readonly ChurchSeedRecord[],
  seenPublicIds: Set<string>,
  seenNameAddress: Set<string>,
  isNearbyDup: (candidate: ChurchSeedRecord, existing: readonly ChurchSeedRecord[]) => boolean,
): void {
  for (const record of records) {
    const key = nameAddressKey(record)
    const isDup = seenPublicIds.has(record.publicId) || seenNameAddress.has(key) || isNearbyDup(record, target)
    if (isDup) continue

    seenPublicIds.add(record.publicId)
    seenNameAddress.add(key)
    target.push(record)
  }
}

export function deduplicateSeedChurches(
  primary: readonly ChurchSeedRecord[],
  fallback: readonly ChurchSeedRecord[],
): ChurchSeedRecord[] {
  const merged: ChurchSeedRecord[] = []
  const seenPublicIds = new Set<string>()
  const seenNameAddress = new Set<string>()

  appendUniqueRecords(merged, primary, seenPublicIds, seenNameAddress, isNearbyPrimaryDuplicate)
  appendUniqueRecords(merged, fallback, seenPublicIds, seenNameAddress, isNearbyFallbackDuplicate)

  return merged
}

function assertValidFields(record: ChurchSeedRecord): void {
  if (!UUID_REGEX.test(record.publicId)) {
    throw new Error(`Invalid publicId "${record.publicId}" for church "${record.name}"`)
  }
  if (!isWithinBrazilBounds(record.lat, record.lon)) {
    throw new Error(`Coordinates (${record.lat}, ${record.lon}) outside Brazil bounds for church "${record.name}"`)
  }
}

function assertUniqueSourceKey(record: ChurchSeedRecord, sourceKeys: Set<string>): void {
  if (record.sourceId === null) return

  const srcKey = `${record.denomination}::${record.sourceId}`
  if (sourceKeys.has(srcKey)) {
    throw new Error(`Duplicate (denomination, sourceId) "${srcKey}"`)
  }
  sourceKeys.add(srcKey)
}

function assertUniqueKeys(record: ChurchSeedRecord, sets: ValidationSets): void {
  if (sets.publicIds.has(record.publicId)) {
    throw new Error(`Duplicate publicId "${record.publicId}" for church "${record.name}"`)
  }
  sets.publicIds.add(record.publicId)

  const naKey = nameAddressKey(record)
  if (sets.nameAddresses.has(naKey)) {
    throw new Error(`Duplicate (name, address) "${record.name}" / "${record.address}"`)
  }
  sets.nameAddresses.add(naKey)

  assertUniqueSourceKey(record, sets.sourceKeys)
}

export function validateSeedChurches(churches: readonly ChurchSeedRecord[]): void {
  const sets: ValidationSets = {
    publicIds: new Set(),
    nameAddresses: new Set(),
    sourceKeys: new Set(),
  }

  for (const record of churches) {
    assertValidFields(record)
    assertUniqueKeys(record, sets)
  }
}

async function readSeedFile(dirPath: string, fileName: string): Promise<ChurchSeedRecord[]> {
  const fileUrl = pathToFileURL(path.resolve(dirPath, fileName))
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- whitelisted seed filenames inside controlled dir
    const raw = await readFile(fileUrl, 'utf8')
    return JSON.parse(raw) as ChurchSeedRecord[]
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return []
    throw error
  }
}

export async function loadSeedChurchesFromDir(dirPath: string): Promise<ChurchSeedRecord[]> {
  const primaryChunks = await Promise.all(PRIMARY_SEED_FILES.map((file) => readSeedFile(dirPath, file)))
  const fallback = await readSeedFile(dirPath, FALLBACK_SEED_FILE)
  const merged = deduplicateSeedChurches(primaryChunks.flat(), fallback)

  validateSeedChurches(merged)
  return merged
}

export async function loadSeedChurchesFromDirStrict(dirPath: string): Promise<ChurchSeedRecord[]> {
  try {
    await access(dirPath)
  } catch {
    throw new Error(`Seed data directory is missing or unreadable: ${dirPath}`)
  }

  const churches = await loadSeedChurchesFromDir(dirPath)
  if (churches.length === 0) {
    throw new Error(`No churches found in seed data directory (refusing empty seed): ${dirPath}`)
  }
  return churches
}

async function runUpsertBatches(client: PoolClient, churches: readonly ChurchSeedRecord[]): Promise<SeedUpsertStats> {
  let inserted = 0
  let updated = 0

  for (let i = 0; i < churches.length; i += UPSERT_BATCH_SIZE) {
    const batch = churches.slice(i, i + UPSERT_BATCH_SIZE)
    const res = await client.query<{ inserted: number; updated: number }>(UPSERT_BATCH_SQL, [JSON.stringify(batch)])
    const counts = res.rows[0] ?? { inserted: 0, updated: 0 }
    inserted += counts.inserted
    updated += counts.updated
  }

  return {
    total: churches.length,
    inserted,
    updated,
    skipped: churches.length - inserted - updated,
  }
}

export async function upsertSeedChurchesTransactional(
  pool: Pool,
  churches: readonly ChurchSeedRecord[],
): Promise<SeedUpsertStats> {
  validateSeedChurches(churches)

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`SELECT pg_advisory_xact_lock(${SEED_ADVISORY_LOCK_KEY})`)
    await client.query(PRUNE_STALE_CATALOG_SQL, [churches.map((church) => church.publicId)])
    const stats = await runUpsertBatches(client, churches)
    await client.query('COMMIT')
    return stats
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
