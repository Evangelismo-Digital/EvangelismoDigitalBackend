import 'dotenv/config'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createGoogleMapsFetcher, geocodeChurchesWithCache } from './geocoder'
import { CleanedChurchRecord, QuarantinedGeocodeRecord } from './types'

const CACHE_DIR = path.resolve(process.cwd(), '.cache/churches-etl')
const SEED_DATA_DIR = path.resolve(process.cwd(), 'prisma/seed-data')
const CACHE_FILE = path.join(CACHE_DIR, 'geocode-cache.jsonl')

function parseArg(flag: string, fallback: string): string {
  const idx = process.argv.indexOf(flag)
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1]
  return fallback
}

function summarizeQuarantine(items: QuarantinedGeocodeRecord[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const q of items) {
    counts[q.reason] = (counts[q.reason] ?? 0) + 1
  }
  return counts
}

const ALL_TARGETS = ['ipb', 'cbn', 'uiecb', 'cieadespel', 'holiness', 'ad-belem'] as const
type GeocodeTarget = (typeof ALL_TARGETS)[number]

function resolveTargets(onlyArg: string): GeocodeTarget[] {
  if (onlyArg.toLowerCase() === 'all') return [...ALL_TARGETS]
  const requested = onlyArg
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s): s is GeocodeTarget => (ALL_TARGETS as readonly string[]).includes(s))
  if (requested.length === 0) {
    throw new Error(`Invalid --only value "${onlyArg}". Expected one of: all, ${ALL_TARGETS.join(', ')}`)
  }
  return requested
}

async function runDenomination(
  key: GeocodeTarget,
  apiKey: string,
  remainingBudget: number,
  concurrency: number,
  dryRun: boolean,
): Promise<number> {
  const cleanedPath = path.join(CACHE_DIR, `cleaned-${key}.json`)
  const cleaned = JSON.parse(await readFile(cleanedPath, 'utf8')) as CleanedChurchRecord[]

  console.log(`\n=== Geocoding ${key.toUpperCase()} (${cleaned.length} cleaned churches) ===`)
  const fetcher = createGoogleMapsFetcher(apiKey)

  const res = await geocodeChurchesWithCache(cleaned, {
    cacheFile: CACHE_FILE,
    fetcher,
    maxRequests: remainingBudget,
    concurrency,
    dryRun,
    onProgress: (done, total, apiCalls, cacheHits) => {
      console.log(`[${key.toUpperCase()}] ${done}/${total} (api=${apiCalls}, cache=${cacheHits})`)
    },
  })

  await mkdir(SEED_DATA_DIR, { recursive: true })
  if (!dryRun) {
    await writeFile(path.join(SEED_DATA_DIR, `${key}.json`), `${JSON.stringify(res.accepted, null, 2)}\n`, 'utf8')
    await writeFile(path.join(CACHE_DIR, `audit-${key}.json`), `${JSON.stringify(res.audit, null, 2)}\n`, 'utf8')
    await writeFile(
      path.join(CACHE_DIR, `quarantined-${key}.json`),
      `${JSON.stringify(res.quarantined, null, 2)}\n`,
      'utf8',
    )
  }

  console.log(`[${key.toUpperCase()}] Geocode summary:`, {
    ...res.stats,
    quarantineReasons: summarizeQuarantine(res.quarantined),
  })

  return res.stats.apiCalls
}

async function main() {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY?.trim() ?? ''
  const dryRun = process.argv.includes('--dry-run')
  const maxRequests = Number(parseArg('--max-requests', '10000'))
  const concurrency = Number(parseArg('--concurrency', '12'))
  const only = parseArg('--only', 'all').toLowerCase()

  if (!dryRun && !apiKey) {
    throw new Error('GOOGLE_MAPS_API_KEY is missing in .env')
  }

  const targets = resolveTargets(only)
  let usedCalls = 0

  for (const target of targets) {
    const remaining = Math.max(0, maxRequests - usedCalls)
    usedCalls += await runDenomination(target, apiKey, remaining, concurrency, dryRun)
  }

  console.log(`\n=== Geocoding complete. Total Google API calls this run: ${usedCalls} ===`)
}

main().catch((error) => {
  console.error('Geocoding failed:', error)
  process.exit(1)
})
