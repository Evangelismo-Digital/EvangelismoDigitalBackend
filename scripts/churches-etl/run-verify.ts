import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  loadSeedChurchesFromDir,
  validateSeedChurches,
} from '../../src/modules/churches/seed/church-seed-loader'
import { haversineKm, isWithinStateBounds } from './brazil-geo-bounds'
import { GeocodeAuditEntry } from './types'

const SEED_DATA_DIR = path.resolve(process.cwd(), 'prisma/seed-data')
const CACHE_DIR = path.resolve(process.cwd(), '.cache/churches-etl')
const ADDRESS_FORMAT =
  /^[^,]+, (?:\d+[A-Za-z0-9/-]*|(?:Qd\.?|Quadra|Lt\.?|Lotes?|Ch[áa]cara|[ÁA]rea Especial|Conj\.?|Conjunto) [A-Za-zÀ-ÿ0-9/.]+(?:-[A-Za-zÀ-ÿ0-9/.]+)?(?: [A-Za-zÀ-ÿ0-9/.]+(?:-[A-Za-zÀ-ÿ0-9/.]+)?)*) - (?:[^,]+, )?(?:[^,-]|-(?!\s))+ - ([A-Z]{2})$/
const PLACEHOLDER_ADDRESS_TEXT = /\b(?:n[aã]o\s+consta|sem\s+bairro|indefinido)\b/i
const ALLOWED_AUDIT_LOCATION_TYPES = new Set(['ROOFTOP', 'RANGE_INTERPOLATED'])

interface AwesomeCepResponse {
  lat?: string
  lng?: string
  state?: string
  city?: string
}

async function fetchCepCoords(cep: string): Promise<{ lat: number; lon: number; uf?: string } | null> {
  try {
    const res = await fetch(`https://cep.awesomeapi.com.br/json/${cep}`, {
      headers: { 'User-Agent': 'EvangelismoDigitalBackend-Verify/1.0' },
    })
    if (!res.ok) return null
    const data = (await res.json()) as AwesomeCepResponse
    const lat = Number(data.lat)
    const lon = Number(data.lng)
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
    return { lat, lon, uf: data.state }
  } catch {
    return null
  }
}

async function main() {
  const sampleSize = Number(process.argv[2] ?? '30')

  const churches = await loadSeedChurchesFromDir(SEED_DATA_DIR)
  validateSeedChurches(churches)

  const byDenom: Record<string, number> = {}
  const byUf: Record<string, number> = {}
  const formatErrors: string[] = []
  const placeholderErrors: string[] = []
  const stateBoundErrors: string[] = []
  const emailWebsiteErrors: string[] = []
  const spatialDupErrors: string[] = []
  const lowPrecisionAuditErrors: string[] = []

  const audits: GeocodeAuditEntry[] = []
  for (const key of ['ipb', 'cbn', 'uiecb', 'cieadespel', 'holiness', 'ad-belem']) {
    try {
      const content = await readFile(path.join(CACHE_DIR, `audit-${key}.json`), 'utf8')
      audits.push(...(JSON.parse(content) as GeocodeAuditEntry[]))
    } catch {
      // Optional if not yet generated
    }
  }
  const auditByPublicId = new Map(audits.map((entry) => [entry.publicId, entry]))

  for (const church of churches) {
    byDenom[church.denomination] = (byDenom[church.denomination] ?? 0) + 1
    if (PLACEHOLDER_ADDRESS_TEXT.test(church.address)) {
      placeholderErrors.push(`${church.denomination}:${church.name} -> "${church.address}"`)
    }
    const auditEntry = auditByPublicId.get(church.publicId)
    if (auditEntry && !ALLOWED_AUDIT_LOCATION_TYPES.has(auditEntry.locationType)) {
      lowPrecisionAuditErrors.push(`${church.denomination}:${church.name} -> ${auditEntry.locationType}`)
    }
    if (church.website) {
      try {
        const parsed = new URL(church.website)
        if (parsed.username || parsed.password) {
          emailWebsiteErrors.push(`${church.denomination}:${church.name} -> "${church.website}"`)
        }
      } catch {
        emailWebsiteErrors.push(`${church.denomination}:${church.name} -> "${church.website}"`)
      }
    }
    const match = ADDRESS_FORMAT.exec(church.address)
    if (!match) {
      formatErrors.push(`${church.denomination}:${church.name} -> "${church.address}"`)
      continue
    }
    const uf = match[1]
    byUf[uf] = (byUf[uf] ?? 0) + 1
    if (!isWithinStateBounds(uf, church.lat, church.lon)) {
      stateBoundErrors.push(`${church.denomination}:${church.name} (${uf}) -> (${church.lat}, ${church.lon})`)
    }
  }

  for (let i = 0; i < churches.length; i++) {
    const a = churches[i]
    for (let j = i + 1; j < churches.length; j++) {
      const b = churches[j]
      if (a.denomination !== b.denomination) continue
      if (Math.abs(a.lat - b.lat) > 0.001 || Math.abs(a.lon - b.lon) > 0.001) continue
      const distMeters = haversineKm(a.lat, a.lon, b.lat, b.lon) * 1000
      if (distMeters <= 25) {
        spatialDupErrors.push(`${a.denomination} (${Math.round(distMeters)}m): "${a.name}" <-> "${b.name}"`)
      }
    }
  }

  console.log('=== Dataset Integrity Summary ===')
  console.log({
    totalMerged: churches.length,
    byDenomination: byDenom,
    statesCovered: Object.keys(byUf).length,
    formatErrors: formatErrors.length,
    placeholderErrors: placeholderErrors.length,
    stateBoundErrors: stateBoundErrors.length,
    emailWebsiteErrors: emailWebsiteErrors.length,
    spatialDupErrors: spatialDupErrors.length,
    lowPrecisionAuditErrors: lowPrecisionAuditErrors.length,
  })

  if (formatErrors.length > 0) {
    console.error('Format errors (first 10):', formatErrors.slice(0, 10))
    process.exit(1)
  }
  if (placeholderErrors.length > 0) {
    console.error('Placeholder neighborhood errors (first 10):', placeholderErrors.slice(0, 10))
    process.exit(1)
  }
  if (stateBoundErrors.length > 0) {
    console.error('State bound errors (first 10):', stateBoundErrors.slice(0, 10))
    process.exit(1)
  }
  if (emailWebsiteErrors.length > 0) {
    console.error('Invalid website errors (first 10):', emailWebsiteErrors.slice(0, 10))
    process.exit(1)
  }
  if (spatialDupErrors.length > 0) {
    console.error('Spatial <=25m duplicate errors (first 10):', spatialDupErrors.slice(0, 10))
    process.exit(1)
  }
  if (lowPrecisionAuditErrors.length > 0) {
    console.error('Low-precision audit errors (first 10):', lowPrecisionAuditErrors.slice(0, 10))
    process.exit(1)
  }

  const withCep = audits.filter((a) => a.cep)
  if (withCep.length > 0 && sampleSize > 0) {
    // Pick evenly spaced records across the sorted list (spans all UFs/denominations)
    const step = Math.max(1, Math.floor(withCep.length / sampleSize))
    const sample: GeocodeAuditEntry[] = []
    for (let i = 0; i < withCep.length && sample.length < sampleSize; i += step) {
      sample.push(withCep[i])
    }

    const distances: number[] = []
    const outliers: Array<{ name: string; address: string; cep: string; distKm: number }> = []

    for (const item of sample) {
      if (!item.cep) continue
      const cepPos = await fetchCepCoords(item.cep)
      if (!cepPos) continue
      const distKm = Number(haversineKm(item.lat, item.lon, cepPos.lat, cepPos.lon).toFixed(2))
      distances.push(distKm)
      if (distKm > 25) {
        outliers.push({ name: item.name, address: item.address, cep: item.cep, distKm })
      }
      await new Promise((r) => setTimeout(r, 250))
    }

    distances.sort((a, b) => a - b)
    const medianKm = distances.length ? distances[Math.floor(distances.length / 2)] : null
    const p95Km = distances.length ? distances[Math.floor(distances.length * 0.95)] : null
    console.log('\n=== Stratified CEP Coordinate Cross-Check ===')
    console.log({
      sampled: sample.length,
      resolvedViaAwesomeApi: distances.length,
      medianDistanceKm: medianKm,
      p95DistanceKm: p95Km,
      maxDistanceKm: distances.at(-1) ?? null,
      outliersOver25Km: outliers,
    })
  }
}

main().catch((error) => {
  console.error('Verification failed:', error)
  process.exit(1)
})
