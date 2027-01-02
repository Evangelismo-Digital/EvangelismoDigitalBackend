import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { toPortugueseTitleCase } from '../cleaner'
import { RawChurchRecord } from '../types'

export const AD_BELEM_SOURCE_URL = 'https://ad.org.br/locations/'
const USER_AGENT = 'EvangelismoDigitalBackend-ETL/1.0 (contact@findhope.digital)'

const HTML_NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  ndash: '–',
  mdash: '—',
  hellip: '…',
}

/** Known municipalities served by AD Ministério do Belém (longest first for unambiguous suffix matching). */
const KNOWN_SP_CITIES: readonly string[] = [
  'Ferraz de Vasconcelos',
  'Santana de Parnaíba',
  'Santana de Parnaiba',
  'São Bernardo do Campo',
  'Sao Bernardo do Campo',
  'São Caetano do Sul',
  'Sao Caetano do Sul',
  'São Lourenço da Serra',
  'Sao Lourenco da Serra',
  'São José dos Campos',
  'Sao Jose dos Campos',
  'Taboão da Serra',
  'Taboao da Serra',
  'Itapecerica da Serra',
  'Francisco Morato',
  'Ribeirão Pires',
  'Ribeirao Pires',
  'Bragança Paulista',
  'Braganca Paulista',
  'Mogi das Cruzes',
  'Embu das Artes',
  'Franco da Rocha',
  'Santa Isabel',
  'Vargem Grande Paulista',
  'Rio Grande da Serra',
  'Pirapora do Bom Jesus',
  'Santo André',
  'Santo Andre',
  'São Paulo',
  'Sao Paulo',
  'Embu-Guaçu',
  'Embu-Guacu',
  'Embu Guaçu',
  'Embu Guacu',
  'Guarulhos',
  'Itaquaquecetuba',
  'Itapevi',
  'Carapicuíba',
  'Carapicuiba',
  'Mairiporã',
  'Mairipora',
  'Caieiras',
  'Cajamar',
  'Barueri',
  'Jandira',
  'Osasco',
  'Cotia',
  'Diadema',
  'Mauá',
  'Maua',
  'Suzano',
  'Poá',
  'Poa',
  'Arujá',
  'Aruja',
  'Atibaia',
  'Igaratá',
  'Igarata',
  'Juquitiba',
  'Jarinu',
  'Guararema',
  'Salesópolis',
  'Salesopolis',
  'Biritiba-Mirim',
  'Biritiba Mirim',
  'Nazaré Paulista',
  'Nazare Paulista',
  'Bom Jesus dos Perdões',
  'Bom Jesus dos Perdoes',
  'Piracaia',
  'Joanópolis',
  'Joanopolis',
  'Jundiaí',
  'Jundiai',
  'Sorocaba',
  'Campinas',
  'Santos',
  'Praia Grande',
  'São Vicente',
  'Sao Vicente',
  'Guarujá',
  'Guaruja',
  'Cubatão',
  'Cubatao',
  'Bertioga',
  'Jacareí',
  'Jacarei',
  'Embu',
]

const LOCAL_SPELLING_OVERRIDES: Record<string, string> = {
  belem: 'Belém',
  'embu - guacu': 'Embu-Guaçu',
  'embu guacu': 'Embu-Guaçu',
  'embu-guacu': 'Embu-Guaçu',
  'artur alvin': 'Artur Alvim',
  itaquaquecetuba: 'Itaquaquecetuba',
  'sao paulo': 'São Paulo',
  carapicuiba: 'Carapicuíba',
  mairipora: 'Mairiporã',
  poa: 'Poá',
  aruja: 'Arujá',
  igarata: 'Igaratá',
  maua: 'Mauá',
  'santo andre': 'Santo André',
  'taboao da serra': 'Taboão da Serra',
  'braganca paulista': 'Bragança Paulista',
  'ribeirao pires': 'Ribeirão Pires',
  'santana de parnaiba': 'Santana de Parnaíba',
  'sao bernardo do campo': 'São Bernardo do Campo',
  'sao caetano do sul': 'São Caetano do Sul',
  'sao miguel paulista': 'São Miguel Paulista',
  'sao mateus': 'São Mateus',
  'sao lucas': 'São Lucas',
  'jardim sao luis': 'Jardim São Luís',
  'vila fatima': 'Vila Fátima',
  'freguesia do o': 'Freguesia do Ó',
  tucuruvi: 'Tucuruvi',
  jacana: 'Jaçanã',
  grajau: 'Grajaú',
  butanta: 'Butantã',
  'capao redondo': 'Capão Redondo',
  'jd. angela': 'Jd. Ângela',
  'vila nhocune': 'Vila Nhocuné',
  guaianazes: 'Guaianases',
  'pq. sao jorge': 'Pq. São Jorge',
  'pq. res. porto velho': 'Pq. Res. Porto Velho',
}

const PLACEHOLDER_NEIGHBORHOOD_REGEX = /^(?:a\s+definir|n[aã]o\s+consta|sem\s+bairro|indefinido|n\/a|-)$/i
const NEIGHBORHOOD_INCLUDES_CITY_PREFIX_REGEX = /(?:^|\s)(?:nov[ao]|jardim|jd\.?|vila|vl\.?|parque|pq\.?|cidade|ch[aá]cara|recanto|alto|campo|morro|est[aâ]ncia|portal|residencial)$/i

function normalizeLookup(value: string): string {
  return value
    .normalize('NFD')
    .replaceAll(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replaceAll(/[–—]/g, '-')
    .replaceAll(/\s+/g, ' ')
    .trim()
}

function decodeHtmlEntities(input: string): string {
  return input.replaceAll(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (match, hex?: string, dec?: string, named?: string) => {
    if (hex) return String.fromCodePoint(Number.parseInt(hex, 16))
    if (dec) return String.fromCodePoint(Number.parseInt(dec, 10))
    return (named ? HTML_NAMED_ENTITIES[named.toLowerCase()] : undefined) ?? match
  })
}

function stripTagsPreserveNewlines(html: string): string {
  const withBreaks = html.replaceAll(/<br\s*\/?>/gi, '\n')
  let out = ''
  let inTag = false
  for (const ch of withBreaks) {
    if (ch === '<') {
      inTag = true
    } else if (ch === '>') {
      inTag = false
    } else if (!inTag) {
      out += ch
    }
  }
  return decodeHtmlEntities(out).replaceAll('\u00a0', ' ').trim()
}

export function formatAdBelemName(rawTitle: string): { displayName: string; localLabel: string } {
  const decoded = decodeHtmlEntities(rawTitle).replaceAll(/\s+/g, ' ').trim()
  const withoutSector = decoded
    .replace(/^SETOR\s+\d+\s*(?:[–—-]\s*)?/i, '')
    .replaceAll(/\s*[–—]\s*/g, ' - ')
    .replaceAll(/\s+/g, ' ')
    .trim()

  const lookup = normalizeLookup(withoutSector)
  const localLabel = LOCAL_SPELLING_OVERRIDES[lookup] ?? toPortugueseTitleCase(withoutSector.replaceAll(/\s*-\s*/g, '-'))

  return {
    displayName: `Assembleia de Deus Ministério do Belém — ${localLabel}`,
    localLabel,
  }
}

function escapeRegExp(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function canonicalCityName(rawCity: string): string {
  const lookup = normalizeLookup(rawCity)
  return LOCAL_SPELLING_OVERRIDES[lookup] ?? toPortugueseTitleCase(rawCity)
}

function sanitizeNeighborhood(value: string): string {
  const spaced = value.replaceAll(/(\S)\(/g, '$1 (').replaceAll(/\s+/g, ' ').trim()
  if (!spaced || PLACEHOLDER_NEIGHBORHOOD_REGEX.test(spaced)) return ''
  return spaced
}

function splitNeighborhoodAndCity(
  tail: string,
  localHint: string,
): { neighborhood: string; city: string } {
  const cleaned = tail.replaceAll(/^[,\s-]+|[,\s-]+$/g, '').trim()
  if (!cleaned) {
    return { neighborhood: '', city: canonicalCityName(localHint) || 'São Paulo' }
  }

  // 1. Explicit newline separation: "Centro\nIgaratá"
  if (cleaned.includes('\n')) {
    const parts = cleaned
      .split('\n')
      .map((p) => p.replaceAll(/^[,\s-]+|[,\s-]+$/g, '').trim())
      .filter(Boolean)
    if (parts.length >= 2) {
      const city = parts.at(-1) ?? ''
      const neighborhood = parts.slice(0, -1).join(' ')
      return { neighborhood: sanitizeNeighborhood(neighborhood), city: canonicalCityName(city) }
    }
  }

  const singleLine = cleaned.replaceAll(/\s+/g, ' ').trim()

  // 2. Explicit comma separation: "Vila Santa Libania, Bragança Paulista"
  const lastComma = singleLine.lastIndexOf(',')
  if (lastComma > 0) {
    const left = singleLine.slice(0, lastComma).trim()
    const right = singleLine.slice(lastComma + 1).trim()
    if (right) {
      return { neighborhood: sanitizeNeighborhood(left), city: canonicalCityName(right) }
    }
  }

  // 3. Match known SP city at the end (handles BOTH space-separated "Centro Osasco" and glued "BelenzinhoSão Paulo")
  for (const known of KNOWN_SP_CITIES) {
    const re = new RegExp(`(.*)${escapeRegExp(known)}$`, 'i')
    const match = re.exec(singleLine)
    if (match) {
      const rawPrefix = match[1].replaceAll(/[,\s-]+$/g, '').trim()
      const neighborhood = NEIGHBORHOOD_INCLUDES_CITY_PREFIX_REGEX.test(rawPrefix) ? singleLine : rawPrefix
      return {
        neighborhood: sanitizeNeighborhood(neighborhood),
        city: canonicalCityName(known),
      }
    }
  }

  // 4. Match localHint at the end if it is a city name
  if (localHint) {
    const re = new RegExp(`(.*)${escapeRegExp(localHint)}$`, 'i')
    const match = re.exec(singleLine)
    if (match) {
      const rawPrefix = match[1].replaceAll(/[,\s-]+$/g, '').trim()
      const neighborhood = NEIGHBORHOOD_INCLUDES_CITY_PREFIX_REGEX.test(rawPrefix) ? singleLine : rawPrefix
      return {
        neighborhood: sanitizeNeighborhood(neighborhood),
        city: canonicalCityName(localHint),
      }
    }
  }

  // 5. Fallback: treat entire tail as neighborhood in São Paulo
  return { neighborhood: sanitizeNeighborhood(singleLine), city: 'São Paulo' }
}

export function parseAdBelemAddress(
  rawAddress: string,
  localHint = '',
): { streetAndNumber: string; neighborhood: string; city: string; uf: string; cep: string } {
  const normalized = stripTagsPreserveNewlines(rawAddress)
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .replaceAll(/[–—]/g, '-')

  // Extract CEP (8 digits, optional hyphen, optional "CEP:" prefix)
  let cep = ''
  let withoutCep = normalized.replace(/[\s,]*\b(?:cep[:.\s]*)?(\d{5})-?(\d{3})\b\.?/gi, (_, p1: string, p2: string) => {
    if (!cep) cep = `${p1}-${p2}`
    return ''
  })
  withoutCep = withoutCep.replace(/[\s,]*\bBrasil\b\.?$/i, '').trim()

  // Extract trailing UF ("- SP", "/ SP", ", SP", or standalone "SP" at end)
  let uf = 'SP'
  const ufMatch = /(?:[-/,]\s*|\s+)([A-Z]{2})\s*[,.]?\s*$/.exec(withoutCep)
  if (ufMatch) {
    uf = ufMatch[1].toUpperCase()
    withoutCep = withoutCep.slice(0, ufMatch.index).trim()
  }

  // Split street+number from neighborhood+city using the first " - " separator (or first newline if no " - ")
  let streetAndNumber = ''
  let tail = ''
  const dashIdx = withoutCep.search(/\s+-\s+/)
  if (dashIdx > 0) {
    streetAndNumber = withoutCep.slice(0, dashIdx).replaceAll(/\s+/g, ' ').trim()
    tail = withoutCep.slice(dashIdx).replace(/^\s+-\s+/, '').trim()
  } else if (withoutCep.includes('\n')) {
    const lines = withoutCep
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
    streetAndNumber = lines[0] ?? ''
    tail = lines.slice(1).join('\n')
  } else {
    // Try splitting after the house number token when comma separates street, number, neighborhood, city
    const parts = withoutCep.split(',').map((p) => p.trim()).filter(Boolean)
    if (parts.length >= 3) {
      streetAndNumber = `${parts[0]}, ${parts[1]}`
      tail = parts.slice(2).join(', ')
    } else {
      streetAndNumber = withoutCep.replaceAll(/\s+/g, ' ').trim()
    }
  }

  const { neighborhood, city } = splitNeighborhoodAndCity(tail, localHint)

  return {
    streetAndNumber: streetAndNumber.replaceAll(/,\s*$/g, '').trim(),
    neighborhood,
    city,
    uf,
    cep,
  }
}

export function parseAdBelemMaxPage(html: string): number {
  const navMatch = /<nav[^>]*paging-navigation[^>]*>([\s\S]*?)<\/nav>/i.exec(html)
  if (!navMatch) return 1

  let maxPage = 1
  for (const match of navMatch[1].matchAll(/\/locations\/page\/(\d+)\//gi)) {
    const pageNum = Number.parseInt(match[1], 10)
    if (Number.isFinite(pageNum) && pageNum > maxPage) {
      maxPage = pageNum
    }
  }
  return maxPage
}

export function parseAdBelemArchiveHtml(html: string): RawChurchRecord[] {
  const records: RawChurchRecord[] = []
  const articleRegex = /<article\b[^>]*\bid=["'](post-\d+)["'][^>]*\bclass=["'][^"']*\bctc_location\b[^"']*["'][^>]*>([\s\S]*?)<\/article>/gi

  for (const match of html.matchAll(articleRegex)) {
    const sourceId = match[1].trim()
    const body = match[2]

    const titleMatch = /<h2[^>]*class=["'][^"']*entry-title-index[^"']*["'][^>]*>\s*<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>\s*<\/h2>/i.exec(body)
    if (!titleMatch) continue

    const sourceUrl = decodeHtmlEntities(titleMatch[1]).trim() || AD_BELEM_SOURCE_URL
    const { displayName, localLabel } = formatAdBelemName(titleMatch[2])

    const addressMatch = /<span[^>]*class=["'][^"']*ctc-address[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(body)
    const rawAddress = addressMatch ? addressMatch[1] : ''
    const parsedAddr = parseAdBelemAddress(rawAddress, localLabel)

    const phoneMatch = /<span[^>]*class=["'][^"']*ctc-phone[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(body)
    const rawPhone = phoneMatch ? stripTagsPreserveNewlines(phoneMatch[1]).replaceAll(/\s+/g, ' ').trim() : ''

    const emailMatch = /<span[^>]*class=["'][^"']*ctc-message[^"']*["'][^>]*>[\s\S]*?href=["']mailto:([^"']+)["']/i.exec(body)
    const rawEmail = emailMatch ? decodeHtmlEntities(emailMatch[1]).trim() : ''

    records.push({
      denomination: 'AD BELÉM',
      sourceUrl,
      sourceId,
      rawName: displayName,
      rawStreetAndNumber: parsedAddr.streetAndNumber,
      rawNeighborhood: parsedAddr.neighborhood,
      rawCity: parsedAddr.city,
      rawState: parsedAddr.uf,
      rawCep: parsedAddr.cep,
      rawPhone,
      rawEmail,
      rawWebsite: '',
    })
  }

  return records
}

async function fetchArchivePage(page: number): Promise<string> {
  const url = page <= 1 ? AD_BELEM_SOURCE_URL : `${AD_BELEM_SOURCE_URL}page/${page}/`
  const res = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml',
    },
  })
  if (!res.ok) {
    throw new Error(`AD Belém archive page ${page} returned HTTP ${res.status}`)
  }
  return res.text()
}

export async function collectAdBelemChurches(rawDir: string): Promise<RawChurchRecord[]> {
  await mkdir(rawDir, { recursive: true })

  const page1Html = await fetchArchivePage(1)
  await writeFile(path.join(rawDir, 'ad-belem-p01.html'), page1Html, 'utf8')
  const maxPage = parseAdBelemMaxPage(page1Html)

  const seenIds = new Set<string>()
  const all: RawChurchRecord[] = []

  const appendUnique = (rows: RawChurchRecord[]) => {
    for (const row of rows) {
      if (!seenIds.has(row.sourceId)) {
        seenIds.add(row.sourceId)
        all.push(row)
      }
    }
  }

  appendUnique(parseAdBelemArchiveHtml(page1Html))
  console.log(`[AD BELÉM] page 1/${maxPage}: ${all.length} churches`)

  for (let page = 2; page <= maxPage; page++) {
    await new Promise((r) => setTimeout(r, 400))
    const html = await fetchArchivePage(page)
    const padded = String(page).padStart(2, '0')
    await writeFile(path.join(rawDir, `ad-belem-p${padded}.html`), html, 'utf8')
    const parsed = parseAdBelemArchiveHtml(html)
    appendUnique(parsed)
    console.log(`[AD BELÉM] page ${page}/${maxPage}: +${parsed.length} (total ${all.length})`)
  }

  return all
}
