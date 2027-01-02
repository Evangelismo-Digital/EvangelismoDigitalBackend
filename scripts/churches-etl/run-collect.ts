import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { cleanBatch } from './cleaner'
import { collectCbnChurches, parseCbnGridJs } from './parsers/cbn-parser'
import {
  CieadespelIndexEntry,
  collectCieadespelChurches,
  parseCieadespelDetailHtml,
} from './parsers/cieadespel-parser'
import { collectIpbChurches, IPB_CHURCH_TYPES, parseIpbHtml } from './parsers/ipb-parser'
import { collectUiecbChurches, parseUiecbCongregations, UiecbApiCongregation } from './parsers/uiecb-parser'
import { collectHolinessChurches, parseHolinessPageHtml } from './parsers/holiness-parser'
import { collectAdBelemChurches, parseAdBelemArchiveHtml } from './parsers/ad-belem-parser'
import { RawChurchRecord, RejectedChurchRecord } from './types'

const CACHE_DIR = path.resolve(process.cwd(), '.cache/churches-etl')
const RAW_DIR = path.join(CACHE_DIR, 'raw')
const ALL_SOURCES = ['ipb', 'cbn', 'uiecb', 'cieadespel', 'holiness', 'ad-belem'] as const
type SourceKey = (typeof ALL_SOURCES)[number]

function parseArg(flag: string, fallback: string): string {
  const idx = process.argv.indexOf(flag)
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1]
  return fallback
}

function resolveTargets(onlyArg: string): SourceKey[] {
  if (onlyArg.toLowerCase() === 'all') return [...ALL_SOURCES]
  const requested = onlyArg
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s): s is SourceKey => (ALL_SOURCES as readonly string[]).includes(s))
  if (requested.length === 0) {
    throw new Error(`Invalid --only value "${onlyArg}". Expected one of: all, ${ALL_SOURCES.join(', ')}`)
  }
  return requested
}

function summarizeReasons(rejected: RejectedChurchRecord[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const item of rejected) {
    counts[item.reason] = (counts[item.reason] ?? 0) + 1
  }
  return counts
}

async function parseIpbFromRaw(): Promise<RawChurchRecord[]> {
  const all: RawChurchRecord[] = []
  for (const { code, label } of IPB_CHURCH_TYPES) {
    const html = await readFile(path.join(RAW_DIR, `ipb-tipo-${code}.html`), 'utf8')
    const parsed = parseIpbHtml(html, code)
    console.log(`[IPB from-raw] tipo=${code} (${label}): ${parsed.length} cards`)
    all.push(...parsed)
  }
  return all
}

async function parseCbnFromRaw(): Promise<RawChurchRecord[]> {
  const files = (await readdir(RAW_DIR))
    .filter((f) => /^cbn-[A-Z]{2}-p\d+\.js$/.test(f))
    .sort()

  const all: RawChurchRecord[] = []
  const seenIds = new Set<string>()

  for (const file of files) {
    const uf = /^cbn-([A-Z]{2})-/.exec(file)?.[1] ?? ''
    const js = await readFile(path.join(RAW_DIR, file), 'utf8')
    const parsed = parseCbnGridJs(js, uf)
    for (const row of parsed.rows) {
      if (!seenIds.has(row.sourceId)) {
        seenIds.add(row.sourceId)
        all.push(row)
      }
    }
  }
  console.log(`[CBN from-raw] parsed ${all.length} unique churches from ${files.length} pages`)
  return all
}

async function parseUiecbFromRaw(): Promise<RawChurchRecord[]> {
  const files = (await readdir(RAW_DIR))
    .filter((f) => /^uiecb-p\d+\.json$/.test(f))
    .sort()

  const all: RawChurchRecord[] = []
  const seenIds = new Set<string>()

  for (const file of files) {
    const items = JSON.parse(await readFile(path.join(RAW_DIR, file), 'utf8')) as UiecbApiCongregation[]
    for (const row of parseUiecbCongregations(items)) {
      if (!seenIds.has(row.sourceId)) {
        seenIds.add(row.sourceId)
        all.push(row)
      }
    }
  }
  console.log(`[UIECB from-raw] parsed ${all.length} unique churches from ${files.length} pages`)
  return all
}

async function parseCieadespelFromRaw(): Promise<RawChurchRecord[]> {
  const entries = JSON.parse(
    await readFile(path.join(RAW_DIR, 'cieadespel-entries.json'), 'utf8'),
  ) as CieadespelIndexEntry[]
  const htmlDir = path.join(RAW_DIR, 'cieadespel')
  const all: RawChurchRecord[] = []

  for (const entry of entries) {
    try {
      const html = await readFile(path.join(htmlDir, `${entry.slug}.html`), 'utf8')
      const parsed = parseCieadespelDetailHtml(html, entry.slug, entry.uf)
      if (parsed) all.push(parsed)
    } catch {
      // Skip missing cached HTML if entry failed originally
    }
  }
  console.log(`[CIEADESPEL from-raw] parsed ${all.length} unique churches from ${entries.length} entries`)
  return all
}

async function parseHolinessFromRaw(): Promise<RawChurchRecord[]> {
  const pageJson = JSON.parse(await readFile(path.join(RAW_DIR, 'holiness-page-11.json'), 'utf8')) as {
    content?: { rendered?: string }
  }
  const parsed = parseHolinessPageHtml(pageJson.content?.rendered ?? '')
  console.log(`[HOLINESS from-raw] parsed ${parsed.length} Brazilian churches from cached WP REST page`)
  return parsed
}

async function parseAdBelemFromRaw(): Promise<RawChurchRecord[]> {
  const files = (await readdir(RAW_DIR))
    .filter((f) => /^ad-belem-p\d+\.html$/.test(f))
    .sort()

  const all: RawChurchRecord[] = []
  const seenIds = new Set<string>()

  for (const file of files) {
    const html = await readFile(path.join(RAW_DIR, file), 'utf8')
    for (const row of parseAdBelemArchiveHtml(html)) {
      if (!seenIds.has(row.sourceId)) {
        seenIds.add(row.sourceId)
        all.push(row)
      }
    }
  }
  console.log(`[AD BELÉM from-raw] parsed ${all.length} unique churches from ${files.length} archive pages`)
  return all
}

async function runSource(key: SourceKey, fromRaw: boolean): Promise<number> {
  const label = key.toUpperCase()
  console.log(`\n=== ${fromRaw ? `Re-parsing ${label} from cached raw files` : `Collecting ${label} churches`} ===`)

  let raw: RawChurchRecord[]
  if (key === 'ipb') raw = fromRaw ? await parseIpbFromRaw() : await collectIpbChurches(RAW_DIR)
  else if (key === 'cbn') raw = fromRaw ? await parseCbnFromRaw() : await collectCbnChurches(RAW_DIR)
  else if (key === 'uiecb') raw = fromRaw ? await parseUiecbFromRaw() : await collectUiecbChurches(RAW_DIR)
  else if (key === 'cieadespel') raw = fromRaw ? await parseCieadespelFromRaw() : await collectCieadespelChurches(RAW_DIR)
  else if (key === 'holiness') raw = fromRaw ? await parseHolinessFromRaw() : await collectHolinessChurches(RAW_DIR)
  else raw = fromRaw ? await parseAdBelemFromRaw() : await collectAdBelemChurches(RAW_DIR)

  await writeFile(path.join(CACHE_DIR, `raw-${key}.json`), JSON.stringify(raw, null, 2), 'utf8')

  const batch = cleanBatch(raw)
  await writeFile(path.join(CACHE_DIR, `cleaned-${key}.json`), JSON.stringify(batch.cleaned, null, 2), 'utf8')
  await writeFile(path.join(CACHE_DIR, `rejected-${key}.json`), JSON.stringify(batch.rejected, null, 2), 'utf8')

  console.log(`[${label}] Summary:`, {
    raw: raw.length,
    cleaned: batch.cleaned.length,
    rejected: batch.rejected.length,
    duplicates: batch.duplicates.length,
    rejectionReasons: summarizeReasons(batch.rejected),
  })

  return batch.cleaned.length
}

async function main() {
  const fromRaw = process.argv.includes('--from-raw')
  const targets = resolveTargets(parseArg('--only', 'all'))
  await mkdir(RAW_DIR, { recursive: true })

  let totalCleaned = 0
  for (const target of targets) {
    totalCleaned += await runSource(target, fromRaw)
  }

  console.log('\n=== Total ready for geocoding ===', totalCleaned)
}

main().catch((error) => {
  console.error('Collection failed:', error)
  process.exit(1)
})
