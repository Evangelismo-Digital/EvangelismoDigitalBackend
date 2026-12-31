import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { RawChurchRecord } from '../types'

const CIEADESPEL_BASE_URL = 'https://cieadespel.com.br'
const CIEADESPEL_WP_ENTRIES_API = `${CIEADESPEL_BASE_URL}/wp-json/wp/v2/wd-entries`
const CIEADESPEL_WP_STATES_API = `${CIEADESPEL_BASE_URL}/wp-json/wp/v2/wd_igrejas_filiadas_estados`

const STATE_NAME_TO_UF: Record<string, string> = {
  acre: 'AC',
  alagoas: 'AL',
  amapa: 'AP',
  amazonas: 'AM',
  bahia: 'BA',
  ceara: 'CE',
  'distrito federal': 'DF',
  'espirito santo': 'ES',
  goias: 'GO',
  maranhao: 'MA',
  'mato grosso': 'MT',
  'mato grosso do sul': 'MS',
  'minas gerais': 'MG',
  para: 'PA',
  paraiba: 'PB',
  parana: 'PR',
  pernambuco: 'PE',
  piaui: 'PI',
  'rio de janeiro': 'RJ',
  'rio grande do norte': 'RN',
  'rio grande do sul': 'RS',
  rondonia: 'RO',
  roraima: 'RR',
  'santa catarina': 'SC',
  'sao paulo': 'SP',
  sergipe: 'SE',
  tocantins: 'TO',
}

const NON_NEIGHBORHOOD_COMPLEMENT_REGEX =
  /^(?:piso|sala|sl\.?|apto?\.?|apartamento|bloco|bl\.?|loja|lj\.?|andar|fundos|frente|casa|sobreloja|subsolo|t[eé]rreo|galp[aã]o|anexo|esq\.?|esquina|pr[oó]ximo|em\s+frente|ao\s+lado)\b/i

const NOMINATIM_REGION_REGEX = /\bregi[aã]o\s+(?:imediata|intermedi[aá]ria|geogr[aá]fica|sudeste|sul|nordeste|norte|centro-oeste|metropolitana)\b/i

function normalizeLookup(value: string): string {
  return value
    .normalize('NFD')
    .replaceAll(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replaceAll(/\s+/g, ' ')
    .trim()
}

export function stateNameToUf(rawState: string): string {
  const trimmed = rawState.trim()
  if (/^[A-Za-z]{2}$/.test(trimmed)) return trimmed.toUpperCase()
  return STATE_NAME_TO_UF[normalizeLookup(trimmed)] ?? ''
}

const HTML_NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  ndash: '–',
  mdash: '—',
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

function cleanCieadespelTitle(rawTitle: string): string {
  return rawTitle
    .replace(/\s*[-–—]\s*[A-Za-z]{2}\s*$/, '')
    .replaceAll(/\s+/g, ' ')
    .trim()
}

function splitAddressAndNeighborhood(
  rawEndereco: string,
  rawComplemento: string,
): { streetAndNumber: string; neighborhood: string } {
  const endereco = rawEndereco.replaceAll(/\s+/g, ' ').trim()
  const complemento = rawComplemento.replaceAll(/\s+/g, ' ').trim()

  // Case 1: Pasted OSM/Nominatim string ("Rua X, 536, Vila Nova Batistini, Batistini, Região Imediata de São Paulo, Região Sudeste")
  if (NOMINATIM_REGION_REGEX.test(endereco) && endereco.includes(',')) {
    const parts = endereco
      .split(',')
      .map((p) => p.trim())
      .filter((p) => p && !NOMINATIM_REGION_REGEX.test(p))
    if (parts.length >= 3) {
      return {
        streetAndNumber: `${parts[0]}, ${parts[1]}`,
        neighborhood: parts[2].replace(/^bairro\s+/i, '').trim(),
      }
    }
    if (parts.length >= 2) {
      return { streetAndNumber: `${parts[0]}, ${parts[1]}`, neighborhood: '' }
    }
  }

  // Case 2: Neighborhood embedded after dash inside Endereço ("Rua Joaquim Francisco de Paulo, 601 - Bairro Chico de Paulo")
  const dashMatch = /^(.+?)\s+[-–—]\s+([^–—-]+)$/.exec(endereco)
  if (dashMatch) {
    const streetPart = dashMatch[1].trim()
    const bairroPart = dashMatch[2]
      .trim()
      .replace(/^bairro\s+/i, '')
      .trim()
    if (bairroPart.length >= 2 && !NON_NEIGHBORHOOD_COMPLEMENT_REGEX.test(bairroPart)) {
      return { streetAndNumber: streetPart, neighborhood: bairroPart }
    }
  }

  // Case 3: Complemento carries the neighborhood (most CIEADESPEL records)
  const cleanComp = complemento.replace(/^bairro\s+/i, '').trim()
  const neighborhood =
    cleanComp.length >= 2 && !NON_NEIGHBORHOOD_COMPLEMENT_REGEX.test(cleanComp) ? cleanComp : ''

  return { streetAndNumber: endereco, neighborhood }
}

/**
 * Parses a CIEADESPEL single church detail HTML page (`<article class="wd-single">`).
 * Strictly ignores `<dt>Responsável</dt>` (pastor PII).
 */
export function parseCieadespelDetailHtml(
  html: string,
  slug: string,
  fallbackUf = '',
): RawChurchRecord | null {
  const titleMatch = /<h1[^>]*class=["'][^"']*wd-single__title[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i.exec(html)
  const rawName = titleMatch ? cleanCieadespelTitle(stripTags(titleMatch[1])) : ''
  if (!rawName) return null

  const fields = new Map<string, string>()
  const dlRegex = /<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/gi
  for (const match of html.matchAll(dlRegex)) {
    const label = normalizeLookup(stripTags(match[1])).replace(/:$/, '')
    // Strictly skip pastor PII
    if (label === 'responsavel') continue
    fields.set(label, stripTags(match[2]))
  }

  const taxSection = /<div[^>]*class=["'][^"']*wd-single__taxonomies[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(html)?.[1] ?? ''
  let uf = ''
  for (const badge of taxSection.matchAll(/<[^>]*class=["'][^"']*wd-badge[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/gi)) {
    const candidate = stateNameToUf(stripTags(badge[1]))
    if (candidate) {
      uf = candidate
      break
    }
  }
  if (!uf) uf = stateNameToUf(fallbackUf)

  const { streetAndNumber, neighborhood } = splitAddressAndNeighborhood(
    fields.get('endereco') ?? '',
    fields.get('complemento') ?? '',
  )

  return {
    denomination: 'CIEADESPEL',
    sourceUrl: `${CIEADESPEL_BASE_URL}/igrejas-filiadas/${slug}/`,
    sourceId: slug,
    rawName,
    rawStreetAndNumber: streetAndNumber,
    rawNeighborhood: neighborhood,
    rawCity: fields.get('cidade') ?? '',
    rawState: uf,
    rawCep: fields.get('cep') ?? '',
    rawPhone: fields.get('telefone') ?? '',
    rawEmail: fields.get('email') ?? fields.get('e-mail') ?? '',
    rawWebsite: fields.get('site') ?? fields.get('website') ?? '',
  }
}

export interface CieadespelIndexEntry {
  id: number
  slug: string
  uf: string
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function fetchWithRetry(url: string): Promise<Response> {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'EvangelismoDigitalBackend-ETL/1.0 (public church directory sync)',
      },
    })
    if (res.status === 429 || res.status >= 500) {
      await sleep(500 * 2 ** attempt)
      continue
    }
    return res
  }
  throw new Error(`CIEADESPEL request failed after retries: ${url}`)
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

export async function collectCieadespelChurches(rawDir: string): Promise<RawChurchRecord[]> {
  const htmlDir = path.join(rawDir, 'cieadespel')
  await mkdir(htmlDir, { recursive: true })

  // 1. Fetch state taxonomy map (termId -> UF)
  const statesRes = await fetchWithRetry(`${CIEADESPEL_WP_STATES_API}?per_page=100`)
  if (!statesRes.ok) throw new Error(`CIEADESPEL states taxonomy failed: HTTP ${statesRes.status}`)
  const statesJson = (await statesRes.json()) as Array<{ id: number; name: string }>
  const stateByTermId = new Map<number, string>()
  for (const term of statesJson) {
    const uf = stateNameToUf(term.name)
    if (uf) stateByTermId.set(term.id, uf)
  }

  // 2. Fetch all entry slugs from WP REST API (3 pages at 100/page)
  const entries: CieadespelIndexEntry[] = []
  let page = 1
  let totalPages = 1
  while (page <= totalPages) {
    const res = await fetchWithRetry(`${CIEADESPEL_WP_ENTRIES_API}?per_page=100&page=${page}`)
    if (!res.ok) throw new Error(`CIEADESPEL wp-entries page ${page} failed: HTTP ${res.status}`)
    const hdrPages = Number(res.headers.get('x-wp-totalpages'))
    if (Number.isFinite(hdrPages) && hdrPages > 0) totalPages = hdrPages
    const items = (await res.json()) as Array<{
      id: number
      slug: string
      wd_igrejas_filiadas_estados?: number[]
    }>
    for (const item of items) {
      const termId = item.wd_igrejas_filiadas_estados?.[0]
      entries.push({
        id: item.id,
        slug: item.slug,
        uf: termId ? (stateByTermId.get(termId) ?? '') : '',
      })
    }
    page++
    if (page <= totalPages) await sleep(300)
  }

  await writeFile(path.join(rawDir, 'cieadespel-entries.json'), JSON.stringify(entries, null, 2), 'utf8')
  console.log(`[CIEADESPEL] Indexed ${entries.length} slugs from WP REST API; fetching detail HTML politely...`)

  // 3. Polite low-concurrency fetch of detail HTML pages (cached per slug)
  const results: RawChurchRecord[] = []
  let cursor = 0
  let fetched = 0
  const concurrency = 3

  async function worker(): Promise<void> {
    while (true) {
      const idx = cursor++
      if (idx >= entries.length) return
      const entry = entries[idx]
      const htmlPath = path.join(htmlDir, `${entry.slug}.html`)
      let html: string
      if (await fileExists(htmlPath)) {
        html = await readFile(htmlPath, 'utf8')
      } else {
        const url = `${CIEADESPEL_BASE_URL}/igrejas-filiadas/${entry.slug}/`
        const res = await fetchWithRetry(url)
        if (!res.ok) {
          console.warn(`[CIEADESPEL] Skipping ${entry.slug}: HTTP ${res.status}`)
          continue
        }
        html = await res.text()
        await writeFile(htmlPath, html, 'utf8')
        await sleep(250)
      }

      const parsed = parseCieadespelDetailHtml(html, entry.slug, entry.uf)
      if (parsed) results.push(parsed)

      fetched++
      if (fetched % 50 === 0 || fetched === entries.length) {
        console.log(`[CIEADESPEL] ${fetched}/${entries.length} detail pages processed`)
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()))
  results.sort((a, b) => a.sourceId.localeCompare(b.sourceId))
  return results
}
