import { appendFile, mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { isWithinBrazilBounds } from '../../src/modules/churches/seed/church-seed-loader'
import { haversineKm, isWithinStateBounds } from './brazil-geo-bounds'
import {
  CleanedChurchRecord,
  FinalChurchSeedRecord,
  GeocodeAuditEntry,
  GoogleGeocodeApiResponse,
  QuarantinedGeocodeRecord,
} from './types'

const HIGH_PRECISION_TYPES = new Set(['ROOFTOP', 'RANGE_INTERPOLATED'])

const ADDRESS_STOP_WORDS = new Set([
  'r', 'rua', 'av', 'avenida', 'tv', 'travessa', 'al', 'alameda', 'est', 'estr', 'estrada',
  'rod', 'rodovia', 'praca', 'pca', 'largo', 'via', 'viela', 'beco', 'passagem', 'servidao',
  'de', 'da', 'do', 'dos', 'das', 'e', 'em', 'na', 'no', 'nas', 'nos', 'a', 'o', 'as', 'os',
  'dr', 'doutor', 'dra', 'doutora', 'prof', 'professor', 'profa', 'professora',
  'sta', 'santo', 'santa', 'sao', 'ns', 'nossa', 'senhora', 'pres', 'presidente',
  'gov', 'governador', 'gen', 'general', 'mal', 'marechal', 'cel', 'coronel',
  'maj', 'major', 'cap', 'capitao', 'ten', 'tenente', 'pe', 'padre', 'pr', 'pastor',
  'dom', 'ver', 'vereador', 'dep', 'deputado', 'sen', 'senador', 'eng', 'engenheiro',
  'des', 'desembargador', 'com', 'comendador', 'min', 'ministro', 'brig', 'brigadeiro',
  'alm', 'almirante', 'visc', 'visconde', 'barao', 'duque', 'conde', 'marques',
  'sgt', 'sargento', 'cb', 'cabo', 'sd', 'soldado', 'jd', 'jardim', 'pq', 'parque', 'vl', 'vila',
  'conj', 'conjunto', 'res', 'residencial', 'cond', 'condominio', 'lot', 'loteamento',
])

const PT_UNITS: Record<number, string> = {
  1: 'um', 2: 'dois', 3: 'tres', 4: 'quatro', 5: 'cinco', 6: 'seis', 7: 'sete', 8: 'oito', 9: 'nove',
  10: 'dez', 11: 'onze', 12: 'doze', 13: 'treze', 14: 'quatorze', 15: 'quinze', 16: 'dezesseis',
  17: 'dezessete', 18: 'dezoito', 19: 'dezenove',
}
const PT_TENS: Record<number, string> = {
  20: 'vinte', 30: 'trinta', 40: 'quarenta', 50: 'cinquenta',
  60: 'sessenta', 70: 'setenta', 80: 'oitenta', 90: 'noventa',
}
const PT_ORDINALS: Record<string, string> = {
  '1a': 'primeira', '1o': 'primeiro', '2a': 'segunda', '2o': 'segundo',
  '3a': 'terceira', '3o': 'terceiro', '4a': 'quarta', '4o': 'quarto',
  '5a': 'quinta', '5o': 'quinto', '6a': 'sexta', '6o': 'sexto',
  '7a': 'setima', '7o': 'setimo', '8a': 'oitava', '8o': 'oitavo',
  '9a': 'nona', '9o': 'nono', '10a': 'decima', '10o': 'decimo',
}

function normalizeAscii(value: string): string {
  return value
    .normalize('NFD')
    .replaceAll(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, ' ')
    .trim()
}

function levenshtein(a: string, b: string): number {
  const m = a.length
  const n = b.length
  const dp: number[][] = Array.from({ length: m + 1 }, (_, i) => [i])
  for (let j = 1; j <= n; j++) dp[0][j] = j
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] =
        a[i - 1] === b[j - 1]
          ? dp[i - 1][j - 1]
          : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1])
    }
  }
  return dp[m][n]
}

function expandNumberToken(token: string): string[] {
  if (PT_ORDINALS[token]) return [PT_ORDINALS[token]]
  if (!/^\d{1,2}$/.test(token)) return [token]
  const n = Number(token)
  if (PT_UNITS[n]) return [PT_UNITS[n]]
  const tens = Math.floor(n / 10) * 10
  const unit = n % 10
  if (PT_TENS[tens]) {
    return unit === 0 ? [PT_TENS[tens]] : [PT_TENS[tens], PT_UNITS[unit]]
  }
  return [token]
}

function tokenizeAddressPart(value: string): string[] {
  const rawTokens = normalizeAscii(value).split(' ').filter(Boolean)
  const filtered = rawTokens.filter((t) => !ADDRESS_STOP_WORDS.has(t))
  const expanded = filtered.flatMap(expandNumberToken)
  // Drop single-letter middle initials (e.g. "M" in "Firmina M Ribeiro") when multi-word
  if (expanded.length >= 2) {
    return expanded.filter((t) => t.length >= 2 || /^\d+$/.test(t))
  }
  return expanded
}

function tokensFuzzyEqual(a: string, b: string): boolean {
  if (a === b) return true
  if (Math.min(a.length, b.length) >= 4 && levenshtein(a, b) <= 1) return true
  return false
}

function normalizeCityTokens(value: string): string {
  return normalizeAscii(value)
    .split(' ')
    .filter(Boolean)
    .flatMap(expandNumberToken)
    .join(' ')
}

function cityNamesEquivalent(a: string, b: string): boolean {
  const na = normalizeCityTokens(a)
  const nb = normalizeCityTokens(b)
  if (!na || !nb) return true
  if (na === nb) return true

  // Official shortened/renamed municipalities (e.g., "Embu" -> "Embu das Artes", "Cabo" -> "Cabo de Santo Agostinho")
  if (na.length >= 4 && nb.startsWith(`${na} `)) return true

  const da = na.replaceAll(/\b(?:de|da|do|dos|das)\b/g, '').replaceAll(/\s+/g, '')
  const db = nb.replaceAll(/\b(?:de|da|do|dos|das)\b/g, '').replaceAll(/\s+/g, '')
  if (da === db) return true

  const maxEdits = Math.max(2, Math.floor(Math.min(da.length, db.length) * 0.15))
  return levenshtein(da, db) <= maxEdits
}

function citiesMatch(sourceCity: string, googleCity: string, googleSublocality: string | null): boolean {
  if (cityNamesEquivalent(sourceCity, googleCity)) return true

  // Brazilian district entered in the city column (e.g., "Jaci Paraná" -> sublocality "Jaci Paraná", city "Porto Velho")
  const normSource = normalizeCityTokens(sourceCity)
  if (googleSublocality && normSource.length >= 4 && normSource !== 'centro') {
    return cityNamesEquivalent(sourceCity, googleSublocality)
  }
  return false
}

function streetsMatch(sourceStreet: string, googleRoute: string): boolean {
  const aTokens = tokenizeAddressPart(sourceStreet)
  const bTokens = tokenizeAddressPart(googleRoute)
  if (aTokens.length === 0 || bTokens.length === 0) return true

  const matched = aTokens.filter((a) => bTokens.some((b) => tokensFuzzyEqual(a, b))).length
  if (matched === 0) return false

  const minLen = Math.min(aTokens.length, bTokens.length)
  const maxLen = Math.max(aTokens.length, bTokens.length)
  if (matched / minLen < 0.5) return false
  if (minLen >= 2 && matched < 2 && matched / maxLen < 0.5) return false
  return true
}

function neighborhoodsOverlap(sourceNeighborhood: string, googleSublocality: string): boolean {
  const aTokens = tokenizeAddressPart(sourceNeighborhood)
  const bTokens = tokenizeAddressPart(googleSublocality)
  if (aTokens.length === 0 || bTokens.length === 0) return true
  return aTokens.some((a) => bTokens.some((b) => tokensFuzzyEqual(a, b)))
}

export type GeocodeFetcher = (query: string, uf: string) => Promise<GoogleGeocodeApiResponse>

export interface GeocodeBatchOptions {
  cacheFile: string
  fetcher: GeocodeFetcher
  maxRequests: number
  concurrency?: number
  dryRun?: boolean
  onProgress?: (done: number, total: number, apiCalls: number, cacheHits: number) => void
}

export interface GeocodeBatchResult {
  accepted: FinalChurchSeedRecord[]
  audit: GeocodeAuditEntry[]
  quarantined: QuarantinedGeocodeRecord[]
  stats: {
    total: number
    accepted: number
    collapsedDuplicates: number
    quarantined: number
    apiCalls: number
    cacheHits: number
    budgetSkipped: number
    byLocationType: Record<string, number>
  }
}

const DEFAULT_SPATIAL_DEDUP_METERS = 25
const NON_ORGANIZED_PREFIX_REGEX = /^(?:congregacao|ponto de pregacao|missao|nucleo|campo missionario)\b/i
const PLACEHOLDER_ADDRESS_REGEX = /\b(?:nao consta|sem bairro|indefinido)\b/i

function stripAccents(value: string): string {
  return value.normalize('NFD').replaceAll(/[\u0300-\u036f]/g, '')
}

function countAccents(value: string): number {
  return (value.match(/[À-ÖØ-öø-ÿ]/g) ?? []).length
}

function scoreChurchRecord(record: FinalChurchSeedRecord): number {
  let score = 0
  const plainName = stripAccents(record.name).trim()
  if (!NON_ORGANIZED_PREFIX_REGEX.test(plainName)) score += 100

  const plainAddr = stripAccents(record.address)
  if (PLACEHOLDER_ADDRESS_REGEX.test(plainAddr)) score -= 40

  score += Math.min(24, countAccents(record.address) * 4)
  score += Math.min(12, countAccents(record.name) * 2)
  if (record.website) score += 5
  if (record.email) score += 3
  if (record.phone) score += 2
  return score
}

/**
 * Collapses same-denomination geocoded duplicates within `proximityMeters` (default 25 m).
 * Picks the canonical record (organized church > congregation, accented clean address,
 * richer contact metadata) and backfills missing phone/email/website from collapsed duplicates.
 */
export function deduplicateGeocodedChurches(
  records: readonly FinalChurchSeedRecord[],
  proximityMeters = DEFAULT_SPATIAL_DEDUP_METERS,
): { unique: FinalChurchSeedRecord[]; collapsed: number; droppedPublicIds: Set<string> } {
  const n = records.length
  const visited = new Uint8Array(n)
  const unique: FinalChurchSeedRecord[] = []
  const droppedPublicIds = new Set<string>()
  const proximityKm = proximityMeters / 1000

  for (let i = 0; i < n; i++) {
    if (visited[i]) continue
    visited[i] = 1
    const cluster: FinalChurchSeedRecord[] = [records[i]]
    const queue = [i]

    while (queue.length > 0) {
      const cur = queue.pop()!
      const a = records[cur]
      for (let j = 0; j < n; j++) {
        if (visited[j]) continue
        const b = records[j]
        if (a.denomination !== b.denomination) continue
        if (Math.abs(a.lat - b.lat) > 0.001 || Math.abs(a.lon - b.lon) > 0.001) continue
        if (haversineKm(a.lat, a.lon, b.lat, b.lon) <= proximityKm) {
          visited[j] = 1
          cluster.push(b)
          queue.push(j)
        }
      }
    }

    if (cluster.length === 1) {
      unique.push(cluster[0])
      continue
    }

    cluster.sort((a, b) => {
      const scoreDiff = scoreChurchRecord(b) - scoreChurchRecord(a)
      if (scoreDiff !== 0) return scoreDiff
      const lenDiff = b.address.length - a.address.length
      if (lenDiff !== 0) return lenDiff
      return a.publicId.localeCompare(b.publicId)
    })

    const merged: FinalChurchSeedRecord = { ...cluster[0] }
    for (let k = 1; k < cluster.length; k++) {
      const dup = cluster[k]
      droppedPublicIds.add(dup.publicId)
      merged.phone = merged.phone ?? dup.phone
      merged.email = merged.email ?? dup.email
      merged.website = merged.website ?? dup.website
    }
    unique.push(merged)
  }

  return {
    unique,
    collapsed: records.length - unique.length,
    droppedPublicIds,
  }
}

export function buildGoogleGeocodeQuery(church: CleanedChurchRecord): string {
  const cepPart = church.cep ? `, ${church.cep.slice(0, 5)}-${church.cep.slice(5)}` : ''
  return `${church.address}${cepPart}, Brasil`
}

function normalizeCacheKey(query: string, uf: string): string {
  return `${uf.toUpperCase()}::${query.trim().toLowerCase().replaceAll(/\s+/g, ' ')}`
}

function getAddressComponentShort(
  components: GoogleGeocodeApiResponse['results'][number]['address_components'],
  type: string,
): string | null {
  return components.find((c) => c.types.includes(type))?.short_name ?? null
}

function getAddressComponentLong(
  components: GoogleGeocodeApiResponse['results'][number]['address_components'],
  ...types: string[]
): string | null {
  for (const type of types) {
    const found = components.find((c) => c.types.includes(type))?.long_name
    if (found) return found
  }
  return null
}

const GOOGLE_STREET_NUMBER_PREFIX = /^(?:n[uú]mero|n[º°.:]?)\s*[:.]?\s*/i

function leadingDigitsNoZero(value: string | null): string | null {
  if (!value) return null
  const stripped = value.trim().replace(GOOGLE_STREET_NUMBER_PREFIX, '')
  const match = /^\d+/.exec(stripped)
  if (!match) return null
  return match[0].replace(/^0+/, '') || '0'
}

function googleHouseNumberMatches(sourceNum: string, rawGoogleStreetNumber: string): boolean {
  const stripped = rawGoogleStreetNumber.trim().replace(GOOGLE_STREET_NUMBER_PREFIX, '')
  const googleLead = leadingDigitsNoZero(stripped)
  if (googleLead === sourceNum) return true

  // Bauru-SP quadra-lote house numbering (e.g. source "732" <-> Google "7-32")
  if (/^\d+-\d+$/.test(stripped)) {
    const joined = stripped.replace('-', '').replace(/^0+/, '') || '0'
    if (joined === sourceNum) return true
  }
  return false
}

function sanitizeGoogleComponent(value: string): string {
  return value
    .replaceAll(/,/g, ' ')
    .replaceAll(/\s+-\s+/g, ' ')
    .replace(/^[-\s]+|[-\s]+$/g, '')
    .replaceAll(/\s+/g, ' ')
    .trim()
}

function buildCanonicalAddress(
  church: CleanedChurchRecord,
  googleRoute: string,
  googleSublocality: string | null,
  googleCity: string | null,
): string {
  const street = sanitizeGoogleComponent(googleRoute) || church.street
  const city = (googleCity ? sanitizeGoogleComponent(googleCity) : '') || church.city

  const cleanGoogleSub = googleSublocality ? sanitizeGoogleComponent(googleSublocality) : ''
  const rawFallbackSub = church.neighborhood ? sanitizeGoogleComponent(church.neighborhood) : ''

  let neighborhood: string | null = null
  if (
    cleanGoogleSub.length >= 2 &&
    !PLACEHOLDER_ADDRESS_REGEX.test(stripAccents(cleanGoogleSub)) &&
    normalizeAscii(cleanGoogleSub) !== normalizeAscii(city)
  ) {
    neighborhood = cleanGoogleSub
  } else if (rawFallbackSub.length >= 2 && !PLACEHOLDER_ADDRESS_REGEX.test(stripAccents(rawFallbackSub))) {
    neighborhood = rawFallbackSub
  }

  return neighborhood
    ? `${street}, ${church.houseNumber} - ${neighborhood}, ${city} - ${church.uf}`
    : `${street}, ${church.houseNumber} - ${city} - ${church.uf}`
}

export function evaluateGeocodeQuality(
  church: CleanedChurchRecord,
  response: GoogleGeocodeApiResponse,
):
  | {
      accepted: true
      lat: number
      lon: number
      locationType: string
      types: string[]
      partialMatch: boolean
      formattedAddress: string
      canonicalAddress: string
    }
  | {
      accepted: false
      reason: string
      locationType: string | null
      types: string[]
      formattedAddress: string | null
      lat: number | null
      lon: number | null
    } {
  if (response.status !== 'OK' || response.results.length === 0) {
    return {
      accepted: false,
      reason: `google_status_${response.status.toLowerCase()}`,
      locationType: null,
      types: [],
      formattedAddress: null,
      lat: null,
      lon: null,
    }
  }

  const top = response.results[0]
  const lat = top.geometry?.location?.lat
  const lon = top.geometry?.location?.lng
  const locationType = top.geometry?.location_type ?? 'UNKNOWN'
  const types = top.types ?? []
  const formattedAddress = top.formatted_address ?? ''
  const partialMatch = Boolean(top.partial_match)
  const components = top.address_components ?? []
  const country = getAddressComponentShort(components, 'country')
  const state = getAddressComponentShort(components, 'administrative_area_level_1')

  const reject = (reason: string) => ({
    accepted: false as const,
    reason,
    locationType,
    types,
    formattedAddress,
    lat,
    lon,
  })

  if (country !== 'BR') return reject(`country_mismatch_${country ?? 'none'}`)
  if (state?.toUpperCase() !== church.uf.toUpperCase()) {
    return reject(`uf_mismatch_expected_${church.uf}_got_${state ?? 'none'}`)
  }
  if (!isWithinBrazilBounds(lat, lon) || !isWithinStateBounds(church.uf, lat, lon)) {
    return reject('out_of_state_bounds')
  }

  if (locationType === 'GEOMETRIC_CENTER') {
    return reject('geometric_center_no_house_pin')
  }
  if (!HIGH_PRECISION_TYPES.has(locationType)) {
    return reject(`low_precision_${locationType.toLowerCase()}`)
  }

  const googleCity = getAddressComponentLong(components, 'administrative_area_level_2', 'locality')
  const googleSublocality = getAddressComponentLong(
    components,
    'sublocality_level_1',
    'sublocality',
    'neighborhood',
  )
  if (googleCity && !citiesMatch(church.city, googleCity, googleSublocality)) {
    return reject('city_mismatch')
  }

  const googleRoute = getAddressComponentLong(components, 'route')
  if (!googleRoute) {
    return reject('missing_route')
  }
  if (!streetsMatch(church.street, googleRoute)) {
    return reject('street_mismatch')
  }

  const sourceNum = leadingDigitsNoZero(church.houseNumber)
  const rawGoogleNum = getAddressComponentLong(components, 'street_number')
  const googleNum = leadingDigitsNoZero(rawGoogleNum)
  if (sourceNum && rawGoogleNum && googleNum && !googleHouseNumberMatches(sourceNum, rawGoogleNum)) {
    return reject('house_number_mismatch')
  }
  if (sourceNum && !googleNum && partialMatch) {
    return reject('missing_street_number')
  }

  const googleCep = (getAddressComponentLong(components, 'postal_code') ?? '').replaceAll(/\D/g, '')
  const isOldGenericCepOnRooftop = locationType === 'ROOFTOP' && Boolean(church.cep?.endsWith('000'))
  if (
    partialMatch &&
    !isOldGenericCepOnRooftop &&
    church.cep &&
    googleCep.length >= 3 &&
    church.cep.slice(0, 3) !== googleCep.slice(0, 3)
  ) {
    return reject('cep_region_mismatch')
  }

  const isNonGenericCep5Mismatch =
    Boolean(church.cep) &&
    !church.cep!.endsWith('000') &&
    googleCep.length >= 5 &&
    church.cep!.slice(0, 5) !== googleCep.slice(0, 5)
  if (
    partialMatch &&
    isNonGenericCep5Mismatch &&
    church.neighborhood &&
    googleSublocality &&
    !neighborhoodsOverlap(church.neighborhood, googleSublocality)
  ) {
    return reject('cep_and_neighborhood_mismatch')
  }

  const canonicalAddress = buildCanonicalAddress(church, googleRoute, googleSublocality, googleCity)

  return {
    accepted: true,
    lat,
    lon,
    locationType,
    types,
    partialMatch,
    formattedAddress,
    canonicalAddress,
  }
}

interface CacheLine {
  key: string
  query: string
  uf: string
  response: GoogleGeocodeApiResponse
}

async function loadCache(cacheFile: string): Promise<Map<string, GoogleGeocodeApiResponse>> {
  const map = new Map<string, GoogleGeocodeApiResponse>()
  try {
    const content = await readFile(cacheFile, 'utf8')
    for (const line of content.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const entry = JSON.parse(trimmed) as CacheLine
        if (entry.key && entry.response) {
          map.set(entry.key, entry.response)
        }
      } catch {
        // Ignore truncated trailing line from interrupted write
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return map
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function createGoogleMapsFetcher(apiKey: string): GeocodeFetcher {
  return async (query: string, uf: string): Promise<GoogleGeocodeApiResponse> => {
    const url = new URL('https://maps.googleapis.com/maps/api/geocode/json')
    url.searchParams.set('address', query)
    url.searchParams.set('region', 'br')
    url.searchParams.set('language', 'pt-BR')
    url.searchParams.set('components', `country:BR|administrative_area:${uf.toUpperCase()}`)
    url.searchParams.set('key', apiKey)

    for (let attempt = 1; attempt <= 4; attempt++) {
      const res = await fetch(url)
      if (res.status === 429 || res.status >= 500) {
        await sleep(500 * 2 ** attempt)
        continue
      }
      const data = (await res.json()) as GoogleGeocodeApiResponse
      if (data.status === 'OVER_QUERY_LIMIT' && attempt < 4) {
        await sleep(1000 * 2 ** attempt)
        continue
      }
      return data
    }

    throw new Error(`Google Maps Geocoding failed after retries for query: ${query}`)
  }
}

export async function geocodeChurchesWithCache(
  churches: readonly CleanedChurchRecord[],
  options: GeocodeBatchOptions,
): Promise<GeocodeBatchResult> {
  await mkdir(path.dirname(options.cacheFile), { recursive: true })
  const cache = await loadCache(options.cacheFile)
  const concurrency = Math.max(1, options.concurrency ?? 8)

  const accepted: FinalChurchSeedRecord[] = []
  const audit: GeocodeAuditEntry[] = []
  const quarantined: QuarantinedGeocodeRecord[] = []
  const byLocationType: Record<string, number> = {}

  let apiCalls = 0
  let cacheHits = 0
  let budgetSkipped = 0
  let processed = 0
  let cursor = 0

  async function processOne(church: CleanedChurchRecord): Promise<void> {
    const query = buildGoogleGeocodeQuery(church)
    const key = normalizeCacheKey(query, church.uf)

    let response = cache.get(key)
    if (response) {
      cacheHits++
    } else if (options.dryRun) {
      budgetSkipped++
      processed++
      return
    } else {
      if (apiCalls >= options.maxRequests) {
        budgetSkipped++
        processed++
        return
      }
      apiCalls++
      response = await options.fetcher(query, church.uf)
      // Cache definitive responses (skip transient OVER_QUERY_LIMIT / UNKNOWN_ERROR)
      if (response.status !== 'OVER_QUERY_LIMIT' && response.status !== 'UNKNOWN_ERROR') {
        cache.set(key, response)
        const line: CacheLine = { key, query, uf: church.uf, response }
        await appendFile(options.cacheFile, `${JSON.stringify(line)}\n`, 'utf8')
      }
    }

    const verdict = evaluateGeocodeQuality(church, response)
    if (verdict.accepted) {
      byLocationType[verdict.locationType] = (byLocationType[verdict.locationType] ?? 0) + 1
      accepted.push({
        publicId: church.publicId,
        name: church.name,
        denomination: church.denomination,
        address: verdict.canonicalAddress,
        phone: church.phone,
        email: church.email,
        website: church.website,
        sourceUrl: church.sourceUrl,
        sourceId: church.sourceId,
        lat: verdict.lat,
        lon: verdict.lon,
      })
      audit.push({
        publicId: church.publicId,
        denomination: church.denomination,
        name: church.name,
        address: verdict.canonicalAddress,
        uf: church.uf,
        cep: church.cep,
        lat: verdict.lat,
        lon: verdict.lon,
        locationType: verdict.locationType,
        types: verdict.types,
        partialMatch: verdict.partialMatch,
        formattedAddress: verdict.formattedAddress,
      })
    } else {
      quarantined.push({
        church,
        reason: verdict.reason,
        query,
        status: response.status,
        locationType: verdict.locationType,
        types: verdict.types,
        formattedAddress: verdict.formattedAddress,
        lat: verdict.lat,
        lon: verdict.lon,
      })
    }

    processed++
    if (options.onProgress && (processed % 100 === 0 || processed === churches.length)) {
      options.onProgress(processed, churches.length, apiCalls, cacheHits)
    }
  }

  async function worker(): Promise<void> {
    while (true) {
      const idx = cursor++
      if (idx >= churches.length) return
      await processOne(churches[idx])
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()))

  const deduped = deduplicateGeocodedChurches(accepted)
  const survivingAudit = audit.filter((entry) => !deduped.droppedPublicIds.has(entry.publicId))

  // Sort deterministically by (name, address) for clean git diffs
  deduped.unique.sort((a, b) => `${a.name}|${a.address}`.localeCompare(`${b.name}|${b.address}`, 'pt-BR'))
  survivingAudit.sort((a, b) => `${a.name}|${a.address}`.localeCompare(`${b.name}|${b.address}`, 'pt-BR'))

  return {
    accepted: deduped.unique,
    audit: survivingAudit,
    quarantined,
    stats: {
      total: churches.length,
      accepted: deduped.unique.length,
      collapsedDuplicates: deduped.collapsed,
      quarantined: quarantined.length,
      apiCalls,
      cacheHits,
      budgetSkipped,
      byLocationType,
    },
  }
}
