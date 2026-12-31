import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { RawChurchRecord } from '../types'

export const UIECB_SOURCE_URL = 'https://uiecb.com.br/igrejas'
const UIECB_API_BASE =
  'https://admin.igreja24h.com.br/api/churches/366e62bc-0e7d-4149-9a6c-1bce63f6732b/congregations'
const PAGE_SIZE = 20

export interface UiecbApiCongregation {
  id: number | string
  name?: string | null
  leadership?: string | null
  phone?: string | null
  site?: string | null
  email?: string | null
  address?: string | null
  city?: string | null
  state?: string | null
  zipcode?: string | null
}

function splitStreetAndNeighborhood(rawAddress: string): { streetAndNumber: string; neighborhood: string } {
  const trimmed = rawAddress.replaceAll(/\s+/g, ' ').trim()
  if (!trimmed) return { streetAndNumber: '', neighborhood: '' }

  // Split on the LAST dash/en-dash separator surrounded by spaces (e.g., "Rua X, 214 – Japuiba")
  // or a glued dash right after a house number (e.g., "Rua Visconde de Rio Branco nº 309- centro")
  const match =
    /^(.+?)\s+[-–—]\s+([^–—-]+)$/.exec(trimmed) ??
    /^(.+?\d)\s*[-–—]\s*([A-Za-zÀ-ÿ][^–—-]*)$/.exec(trimmed)
  if (!match) {
    return { streetAndNumber: trimmed, neighborhood: '' }
  }

  const streetAndNumber = match[1].trim()
  const neighborhood = match[2]
    .trim()
    .replace(/^bairro\s+/i, '')
    .trim()

  return { streetAndNumber, neighborhood }
}

/**
 * Maps UIECB JSON API congregation items to RawChurchRecord.
 * Strictly ignores `leadership` (pastor PII).
 */
export function parseUiecbCongregations(items: readonly UiecbApiCongregation[]): RawChurchRecord[] {
  const rows: RawChurchRecord[] = []

  for (const item of items) {
    const sourceId = String(item.id ?? '').trim()
    const rawName = (item.name ?? '').replaceAll(/\s+/g, ' ').trim()
    if (!sourceId || !rawName) continue

    const { streetAndNumber, neighborhood } = splitStreetAndNeighborhood(item.address ?? '')

    rows.push({
      denomination: 'UIECB',
      sourceUrl: UIECB_SOURCE_URL,
      sourceId,
      rawName,
      rawStreetAndNumber: streetAndNumber,
      rawNeighborhood: neighborhood,
      rawCity: (item.city ?? '').trim(),
      rawState: (item.state ?? '').trim().toUpperCase(),
      rawCep: (item.zipcode ?? '').trim(),
      rawPhone: (item.phone ?? '').trim(),
      rawEmail: (item.email ?? '').trim(),
      rawWebsite: (item.site ?? '').trim(),
    })
  }

  return rows
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function collectUiecbChurches(rawDir: string): Promise<RawChurchRecord[]> {
  await mkdir(rawDir, { recursive: true })
  const all: RawChurchRecord[] = []
  const seenIds = new Set<string>()
  let page = 0
  let totalExpected = Number.POSITIVE_INFINITY

  while (page * PAGE_SIZE < totalExpected) {
    const url = `${UIECB_API_BASE}?page=${page}&size=${PAGE_SIZE}&sort=name,asc`
    const res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        Origin: 'https://uiecb.com.br',
        Referer: 'https://uiecb.com.br/',
        'User-Agent': 'EvangelismoDigitalBackend-ETL/1.0 (public church directory sync)',
      },
    })
    if (!res.ok) {
      throw new Error(`UIECB API failed on page ${page} with HTTP ${res.status}`)
    }

    const headerTotal = Number(res.headers.get('x-total-count'))
    if (Number.isFinite(headerTotal) && headerTotal > 0) {
      totalExpected = headerTotal
    }

    const items = (await res.json()) as UiecbApiCongregation[]
    await writeFile(
      path.join(rawDir, `uiecb-p${String(page).padStart(2, '0')}.json`),
      JSON.stringify(items, null, 2),
      'utf8',
    )

    if (!Array.isArray(items) || items.length === 0) break

    for (const row of parseUiecbCongregations(items)) {
      if (!seenIds.has(row.sourceId)) {
        seenIds.add(row.sourceId)
        all.push(row)
      }
    }

    if (items.length < PAGE_SIZE) break
    page++
    await sleep(350)
  }

  console.log(`[UIECB] Collected ${all.length} unique churches across ${page + 1} pages`)
  return all
}
