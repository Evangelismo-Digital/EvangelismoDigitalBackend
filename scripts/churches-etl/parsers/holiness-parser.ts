import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { RawChurchRecord } from '../types'
import { stateNameToUf } from './cieadespel-parser'

export const HOLINESS_SOURCE_URL = 'https://www.holiness.org.br/busca-igreja/'
export const HOLINESS_WP_PAGE_API = 'https://www.holiness.org.br/wp-json/wp/v2/pages/11'

const TAB_TO_UF: Record<string, string> = {
  amazonas: 'AM',
  goias: 'GO',
  'mato grosso': 'MT',
  'mato grosso do sul': 'MS',
  para: 'PA',
  parana: 'PR',
  'rio de janeiro': 'RJ',
  'sao paulo capital': 'SP',
  'sao paulo interior': 'SP',
}

const SOCIAL_HOST_REGEX = /(?:^|\.)(?:facebook\.com|fb\.com|instagram\.com|youtube\.com|youtu\.be)$/i

function normalizeLookup(value: string): string {
  return value
    .normalize('NFD')
    .replaceAll(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replaceAll(/\s+/g, ' ')
    .trim()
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
    .replaceAll(/\u00a0/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim()
}

function slugifyId(uf: string, name: string): string {
  return `${uf.toLowerCase()}-${normalizeLookup(name).replaceAll(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`
}

function resolveTabUf(tabLabel: string): string | null {
  const key = normalizeLookup(tabLabel)
  if (key.includes('japao') || key.includes('japan')) return null
  return TAB_TO_UF[key] ?? (stateNameToUf(tabLabel) || null)
}

function extractBestWebsite(bodyHtml: string): string {
  const urls: string[] = []
  const linkRegex = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
  for (const match of bodyHtml.matchAll(linkRegex)) {
    const href = decodeHtmlEntities(match[1]).trim()
    if (!/^https?:\/\//i.test(href)) continue
    if (href.includes('/cdn-cgi/')) continue
    urls.push(href)
  }
  if (urls.length === 0) return ''

  const nonSocial = urls.find((raw) => {
    try {
      return !SOCIAL_HOST_REGEX.test(new URL(raw).hostname)
    } catch {
      return false
    }
  })
  return nonSocial ?? urls[0]
}

function inferCityFromTitle(name: string, uf: string): string {
  const cleaned = name
    .replace(/^igreja\s+evang[eé]lica\s+holiness\s+(?:de\s+|do\s+|da\s+|em\s+)?/i, '')
    .replace(/^(?:congrega[cç][aã]o|campo\s+mission[aá]rio|ponto\s+de\s+prega[cç][aã]o)\s+(?:de\s+|do\s+|da\s+|em\s+)?/i, '')
    .replace(/\s*[-–—/]\s*[A-Za-z]{2}\s*$/, '')
    .trim()

  if (!cleaned) return ''
  // Avoid returning neighborhood/church nicknames for São Paulo capital or Rio capital when city is known
  const lower = normalizeLookup(cleaned)
  if (uf === 'RJ' && (lower.includes('ilha do governador') || lower.includes('tijuca'))) {
    return 'Rio de Janeiro'
  }
  return cleaned
}

function looksLikeStreetAddress(line: string): boolean {
  return /(?:^|[\s(])(?:rua|r\.?|av\.?|avenida|al\.?|alameda|estr\.?|estrada|tv\.?|travessa|p[çc]\.?|pra[çc]a|rod\.?|rodovia|largo|via|qd\.?|quadra|shis|sqs|sqn)(?:\s|$)/i.test(
    line,
  )
}

function parseAddressLine(
  line: string,
  churchName: string,
  tabUf: string,
): { streetAndNumber: string; neighborhood: string; city: string; uf: string } {
  let text = line.replaceAll(/\s+/g, ' ').trim()

  // Extract parenthesized street address from prose (e.g. "Escola Genebra (Rua Tamoios, 31, bairro São Francisco)")
  const parenMatch = /\(((?:Rua|R\.|Av\.|Avenida|Estrada|Alameda|Travessa|Praça)[^)]+)\)/i.exec(text)
  if (parenMatch) {
    text = parenMatch[1].trim()
  }

  // Normalize punctuation typos: "Rua Nicola Zwing. 558" -> "Rua Nicola Zwing, 558", "45. Centro" -> "45, Centro"
  text = text
    .replace(/(?<!\b(?:R|Av|Dr|Dra|Prof|Profa|Sr|Sra|Sta|Sto|N|St|Pres|Mal|Cel|Gen|Pe|Pr|Eng|Ver|Dep|Gov|Jd|Pq|Vl|Lot|Qd|Lt))\.\s+(?=\d|[A-ZÀ-Ý])/g, ', ')
    .replace(/(\d+)\.\s+(?=[A-Za-zÀ-ÿ])/g, '$1, ')

  // Extract and strip trailing UF (e.g. ", AM", " – SP", "/SP", " - PR")
  let uf = tabUf
  const trailingUfMatch = /(?:\s*[-–—/]\s*|,\s*)([A-Z]{2})\s*$/.exec(text)
  if (trailingUfMatch) {
    uf = trailingUfMatch[1]
    text = text.slice(0, trailingUfMatch.index).trim()
  }

  // Handle "Street, 262 – Cidade Luíza, Jundiaí" (en-dash or hyphen between number and neighborhood)
  text = text.replace(/(\d+[A-Za-z0-9/-]*)\s+[-–—]\s+/g, '$1, ')

  const parts = text
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)

  // Find index of the house number segment (or embedded number in parts[0])
  let streetAndNumber = ''
  let rest: string[] = []

  if (parts.length >= 2 && /^(?:n[º°ª.]?\s*)?\d+/i.test(parts[1])) {
    streetAndNumber = `${parts[0]}, ${parts[1]}`
    rest = parts.slice(2)
  } else if (parts.length >= 3 && /^(?:qd\.?|quadra|lt\.?|lote)/i.test(parts[1])) {
    // e.g. "Rua F 14, Quadra 22, Lote 01 - 02, Jardim Fortaleza, Cuiabá"
    let idx = 1
    while (idx < parts.length && /^(?:qd\.?|quadra|lt\.?|lote)/i.test(parts[idx])) idx++
    streetAndNumber = parts.slice(0, idx).join(', ')
    rest = parts.slice(idx)
  } else {
    streetAndNumber = parts[0] ?? text
    rest = parts.slice(1)
  }

  // Clean trailing dash-separated city from last element (e.g. "Centro - Paranaguá")
  if (rest.length === 1 && /\s+[-–—]\s+/.test(rest[0])) {
    const splitLast = rest[0].split(/\s+[-–—]\s+/).map((s) => s.trim()).filter(Boolean)
    rest = splitLast
  }

  // Filter out pure reference phrases ("Próximo à rodoviária")
  const cleanRest = rest
    .map((p) => p.replace(/^bairro\s+/i, '').trim())
    .filter((p) => p && !/^pr[oó]ximo\s+[aà]\b/i.test(p))

  let neighborhood = ''
  let city = ''

  if (cleanRest.length >= 2) {
    city = cleanRest.at(-1) ?? ''
    neighborhood = cleanRest.slice(0, -1).join(' - ')
  } else if (cleanRest.length === 1) {
    // Single remaining token: is it the city (matches church title) or the neighborhood?
    const inferred = inferCityFromTitle(churchName, uf)
    if (inferred && normalizeLookup(cleanRest[0]) === normalizeLookup(inferred)) {
      city = cleanRest[0]
    } else {
      neighborhood = cleanRest[0]
      city = inferred
    }
  } else {
    city = inferCityFromTitle(churchName, uf)
  }

  return { streetAndNumber, neighborhood, city, uf }
}

/**
 * Parses `content.rendered` HTML from `GET /wp-json/wp/v2/pages/11` (Holiness directory).
 * Excludes the `Japão` tab (and any foreign entries) cleanly.
 */
export function parseHolinessPageHtml(renderedHtml: string): RawChurchRecord[] {
  const withoutNav = renderedHtml.replaceAll(/<nav[\s\S]*?<\/nav>/gi, '')
  const rows: RawChurchRecord[] = []

  const h4Regex = /<h4[^>]*>([\s\S]*?)<\/h4>/gi
  const h4Matches = [...withoutNav.matchAll(h4Regex)]

  for (let i = 0; i < h4Matches.length; i++) {
    const tabLabel = stripTags(h4Matches[i][1])
    const tabUf = resolveTabUf(tabLabel)
    if (!tabUf) continue

    const sectionStart = (h4Matches[i].index ?? 0) + h4Matches[i][0].length
    const sectionEnd = i + 1 < h4Matches.length ? (h4Matches[i + 1].index ?? withoutNav.length) : withoutNav.length
    const sectionHtml = withoutNav.slice(sectionStart, sectionEnd)

    const h3Regex = /<h3[^>]*>([\s\S]*?)<\/h3>/gi
    const h3Matches = [...sectionHtml.matchAll(h3Regex)]

    for (let j = 0; j < h3Matches.length; j++) {
      const rawName = stripTags(h3Matches[j][1])
      if (!rawName) continue

      const entryStart = (h3Matches[j].index ?? 0) + h3Matches[j][0].length
      const entryEnd = j + 1 < h3Matches.length ? (h3Matches[j + 1].index ?? sectionHtml.length) : sectionHtml.length
      const bodyHtml = sectionHtml.slice(entryStart, entryEnd)

      const rawWebsite = extractBestWebsite(bodyHtml)

      // Split HTML body into plain-text lines by <br> and </p>
      const rawLines = bodyHtml
        .replaceAll(/<\/p>/gi, '\n')
        .replaceAll(/<br\s*\/?>/gi, '\n')
        .split('\n')
        .map((chunk) => stripTags(chunk))
        .filter(Boolean)

      let rawCep = ''
      let rawPhone = ''
      let rawEmail = ''
      const addressCandidates: string[] = []

      for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
        let line = rawLines[lineIdx]
        if (/^correspond[eê]ncias?\b/i.test(line)) continue
        if (/^(?:cultos?|hor[aá]rios?|site|facebook|instagram|youtube|holiness\s+.+\|\s*linktree)\b/i.test(line)) {
          continue
        }

        const emailMatch = /^(?:e-?mail)\s*[:.]?\s*(.+)$/i.exec(line)
        if (emailMatch) {
          if (!rawEmail) rawEmail = emailMatch[1].trim()
          continue
        }

        const phoneMatch = /^(?:tel(?:efone)?|cel(?:ular)?|whatsapp)\s*[:.]?\s*(.+)$/i.exec(line)
        if (phoneMatch) {
          if (!rawPhone) {
            rawPhone = phoneMatch[1].split(/\s*\/\s*/)[0]?.trim() ?? ''
          }
          continue
        }

        const cepOnlyMatch = /^cep\s*[:.]?\s*(\d{4,5}-?\d{3})$/i.exec(line)
        if (cepOnlyMatch) {
          if (!rawCep) rawCep = cepOnlyMatch[1]
          continue
        }

        // Check for inline CEP at end of line (excluding correspondence lines already skipped)
        const inlineCep = /\bcep\s*[:.]?\s*(\d{5}-?\d{3})\b/i.exec(line)
        if (inlineCep && !rawCep) {
          rawCep = inlineCep[1]
          line = line.replace(inlineCep[0], '').replace(/,\s*$/, '').trim()
        }

        // Fix broken CEP split across <br /> (Jundiaí: "... – SP, 1" followed by "CEP 3214-140")
        const nextLine = rawLines[lineIdx + 1] ?? ''
        const splitDigitMatch = /,\s*(\d)\s*$/.exec(line)
        const shortNextCep = /^cep\s*[:.]?\s*(\d{4}-\d{3})$/i.exec(nextLine)
        if (splitDigitMatch && shortNextCep && !rawCep) {
          rawCep = `${splitDigitMatch[1]}${shortNextCep[1]}`
          line = line.slice(0, splitDigitMatch.index).trim()
          lineIdx++ // consume the next CEP line
        }

        if (looksLikeStreetAddress(line)) {
          addressCandidates.push(line)
        }
      }

      if (addressCandidates.length === 0) continue

      // When an entry lists two street lines (e.g. Cuiabá), prefer the line with an explicit numeric house number
      const chosenLine =
        [...addressCandidates].reverse().find((cand) => /,\s*(?:n[º°ª.]?\s*)?\d+/i.test(cand)) ??
        addressCandidates[0]

      const parsed = parseAddressLine(chosenLine, rawName, tabUf)

      rows.push({
        denomination: 'HOLINESS',
        sourceUrl: HOLINESS_SOURCE_URL,
        sourceId: slugifyId(parsed.uf, rawName),
        rawName,
        rawStreetAndNumber: parsed.streetAndNumber,
        rawNeighborhood: parsed.neighborhood,
        rawCity: parsed.city,
        rawState: parsed.uf,
        rawCep,
        rawPhone,
        rawEmail,
        rawWebsite,
      })
    }
  }

  return rows
}

export async function collectHolinessChurches(rawDir: string): Promise<RawChurchRecord[]> {
  await mkdir(rawDir, { recursive: true })
  const res = await fetch(HOLINESS_WP_PAGE_API, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'EvangelismoDigitalBackend-ETL/1.0 (public church directory sync)',
    },
  })
  if (!res.ok) {
    throw new Error(`Holiness WP API failed with HTTP ${res.status}`)
  }

  const pageJson = (await res.json()) as { content?: { rendered?: string } }
  await writeFile(path.join(rawDir, 'holiness-page-11.json'), JSON.stringify(pageJson, null, 2), 'utf8')

  const rendered = pageJson.content?.rendered ?? ''
  const rows = parseHolinessPageHtml(rendered)
  console.log(`[HOLINESS] Collected ${rows.length} Brazilian churches from single WP REST call`)
  return rows
}
