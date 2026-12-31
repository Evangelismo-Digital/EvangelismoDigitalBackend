import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { RawChurchRecord } from '../types'

export const IPB_SOURCE_URL = 'https://www.icalvinus.app/consulta_ipb/anuario_igrejas.html'
const IPB_ENDPOINT = 'https://www.icalvinus.app/consulta_ipb/anuario.php'
const USER_AGENT = 'EvangelismoDigitalBackend-ETL/1.0 (contact@findhope.digital)'

export const IPB_CHURCH_TYPES: ReadonlyArray<{ code: string; label: string }> = [
  { code: '1', label: 'Igreja' },
  { code: '2', label: 'Congregação' },
  { code: '3', label: 'Congregação Presbiterial' },
  { code: '4', label: 'Ponto de Pregação' },
]

const HTML_NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

function decodeHtmlEntities(input: string): string {
  return input.replaceAll(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (match, hex?: string, dec?: string, named?: string) => {
    if (hex) return String.fromCodePoint(Number.parseInt(hex, 16))
    if (dec) return String.fromCodePoint(Number.parseInt(dec, 10))
    return (named ? HTML_NAMED_ENTITIES[named.toLowerCase()] : undefined) ?? match
  })
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replaceAll(/<[^>]+>/g, ' '))
    .replaceAll(/\s+/g, ' ')
    .trim()
}

function makeIpbSourceId(parts: string[]): string {
  const key = parts
    .map((p) =>
      p
        .normalize('NFD')
        .replaceAll(/[\u0300-\u036f]/g, '')
        .trim()
        .toLowerCase()
        .replaceAll(/\s+/g, ' '),
    )
    .join('|')
  return createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 16)
}

/**
 * Parses an IPB address line shaped like:
 * `<street_and_number> - <neighborhood> - <city>/<UF>`
 * Handles sub-neighborhoods containing extra ` - ` by reading `City/UF` from the
 * last ` - ` segment and street+number from the first ` - ` segment.
 */
function splitIpbAddress(line: string): {
  streetAndNumber: string
  neighborhood: string
  city: string
  state: string
} {
  const parts = line.split(/\s+-\s+/).map((p) => p.trim())
  if (parts.length < 2) {
    return { streetAndNumber: line.trim(), neighborhood: '', city: '', state: '' }
  }

  const last = parts.at(-1) ?? ''
  const cityUfMatch = /^(.+?)\/([A-Za-z]{2})$/.exec(last)
  const city = cityUfMatch ? cityUfMatch[1].trim() : last
  const state = cityUfMatch ? cityUfMatch[2].trim().toUpperCase() : ''

  const streetAndNumber = parts[0] ?? ''
  const neighborhood = parts.slice(1, -1).join(' - ').trim()

  return { streetAndNumber, neighborhood, city, state }
}

/**
 * Parses HTML returned by `POST https://www.icalvinus.app/consulta_ipb/anuario.php`.
 * Each church card contains an outer `<div style='font-family: Helvetica, Arial; background-color: rgba(0,0,0,0.05);'>`
 * wrapping a first child `<div style='padding: 15px;'>` (institutional church info)
 * and an optional second child `<div style='background-color: rgba(0,0,0,0.05); padding: 15px;'>` (pastor PII).
 * We parse ONLY the first child div so pastor personal contact details are never extracted (LGPD compliance).
 */
export function parseIpbHtml(html: string, tipo: string): RawChurchRecord[] {
  const cardMarker = /<div\s+style=['"]font-family:\s*Helvetica,\s*Arial;\s*background-color:\s*rgba\(0,\s*0,\s*0,\s*0\.05\);?['"][^>]*>/gi
  const starts: number[] = []
  let match: RegExpExecArray | null
  while ((match = cardMarker.exec(html)) !== null) {
    starts.push(match.index)
  }

  const records: RawChurchRecord[] = []

  for (let i = 0; i < starts.length; i++) {
    const chunk = html.slice(starts[i], starts[i + 1] ?? html.length)

    // Isolate ONLY the first institutional `<div style='padding: 15px;'>...</div>`
    const instMatch = /<div\s+style=['"]padding:\s*15px;?['"]>([\s\S]*?)<\/div>/i.exec(chunk)
    const institutionalOnly = instMatch ? instMatch[1] : chunk

    const nameMatch = /<big>\s*<b>([\s\S]*?)<\/b>\s*<\/big>/i.exec(institutionalOnly)
    if (!nameMatch) continue
    const rawName = stripTags(nameMatch[1])

    const presbMatch = /<\/big>\s*<br\s*\/?>\s*<b>([\s\S]*?)<\/b>/i.exec(institutionalOnly)
    const presbytery = presbMatch ? stripTags(presbMatch[1]) : ''

    // Split institutional block into logical <br>-delimited lines
    const rawLines = institutionalOnly.split(/<br\s*\/?>/i)

    let addressLine = ''
    let rawCep = ''
    let rawPhone = ''
    let rawEmail = ''
    let rawWebsite = ''

    for (const rawLine of rawLines) {
      if (/<big>/i.test(rawLine) || /Presbit[eé]rio/i.test(rawLine)) continue
      const text = stripTags(rawLine)
      if (!text) continue

      if (/^CEP:/i.test(text)) {
        rawCep = text.replace(/^CEP:\s*/i, '').trim()
      } else if (/^Tel:/i.test(text)) {
        const href = /href=['"]tel:([^'"]*)['"]/i.exec(rawLine)?.[1]
        rawPhone = decodeHtmlEntities(href ?? text.replace(/^Tel:\s*/i, '')).trim()
      } else if (/^Email:/i.test(text)) {
        const href = /href=['"]mailto:([^'"]*)['"]/i.exec(rawLine)?.[1]
        rawEmail = decodeHtmlEntities(href ?? text.replace(/^Email:\s*/i, '')).trim()
      } else if (/^Website:/i.test(text)) {
        const href = /href=['"]([^'"]*)['"]/i.exec(rawLine)?.[1]
        rawWebsite = decodeHtmlEntities(href ?? text.replace(/^Website:\s*/i, '')).trim()
      } else if (!addressLine && /\/[A-Za-z]{2}\s*$/.test(text)) {
        addressLine = text
      }
    }

    const { streetAndNumber, neighborhood, city, state } = splitIpbAddress(addressLine)
    const sourceId = makeIpbSourceId([tipo, presbytery, rawName, city, state, streetAndNumber])

    records.push({
      denomination: 'IPB',
      sourceUrl: IPB_SOURCE_URL,
      sourceId,
      rawName,
      rawStreetAndNumber: streetAndNumber,
      rawNeighborhood: neighborhood,
      rawCity: city,
      rawState: state,
      rawCep,
      rawPhone,
      rawEmail,
      rawWebsite,
      churchType: tipo,
      presbytery,
    })
  }

  return records
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function collectIpbChurches(rawDir: string): Promise<RawChurchRecord[]> {
  await mkdir(rawDir, { recursive: true })
  const all: RawChurchRecord[] = []

  for (const { code, label } of IPB_CHURCH_TYPES) {
    const body = new URLSearchParams({
      buscar: 'anu_igrejas',
      tipo: code,
      presb: '',
      igreja: '',
      pastor: '',
      cidade: '',
    })

    const response = await fetch(IPB_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT,
      },
      body: body.toString(),
    })

    if (!response.ok) {
      throw new Error(`IPB fetch failed for tipo=${code} (${label}): HTTP ${response.status}`)
    }

    const html = await response.text()
    await writeFile(path.join(rawDir, `ipb-tipo-${code}.html`), html, 'utf8')

    const parsed = parseIpbHtml(html, code)
    console.log(`[IPB] tipo=${code} (${label}): ${parsed.length} cards`)
    all.push(...parsed)

    await sleep(600)
  }

  return all
}
