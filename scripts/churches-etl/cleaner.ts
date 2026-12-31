import { deterministicChurchPublicId } from '../../src/modules/churches/seed/church-seed-loader'
import { isValidBrazilianUf } from './brazil-geo-bounds'
import { CleanedChurchRecord, RawChurchRecord, RejectedChurchRecord } from './types'

const LOWERCASE_WORDS = new Set(['de', 'da', 'do', 'dos', 'das', 'e', 'em', 'na', 'no', 'nas', 'nos', 'para', 'com', 'a', 'o', 'as', 'os', 'ao', 'à', 'às', 'por'])
const UPPERCASE_WORDS = new Set([
  'IPB', 'CBN', 'UIECB', 'CIEADESPEL', 'IEC', 'IMC', 'PIB', 'PIBVP', 'IBN', 'IB', 'IP', 'IPI', 'AD', 'IEQ', 'IMW', 'ABC',
  'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX',
  'JK', 'BR', 'DF', 'SP', 'RJ', 'MG', 'RS', 'PR', 'SC', 'BA', 'PE', 'CE', 'GO', 'AM', 'PA', 'MT', 'MS', 'ES', 'MA', 'PB', 'RN', 'AL', 'SE', 'PI', 'RO', 'AC', 'AP', 'RR', 'TO',
  'S/A', 'CEASA', 'COHAB', 'CDHU', 'BNH', 'UF',
])
const JUNK_NAMES = new Set(['APAGAR', 'TESTE', 'TEST', 'EXCLUIR', 'N/A', 'NA', '-', '.', 'NONE', 'NULL'])
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

function titleCaseToken(token: string, isFirst: boolean): string {
  if (!token) return token
  // Preserve ordinal numbers like 1ª, 2º, 3ª
  if (/^\d+[ªº°]$/i.test(token)) return token.toLowerCase()

  const stripped = token.replaceAll(/^[(["']+|[\])"',.;:!?]+$/g, '')
  const upper = stripped.toUpperCase()
  if (UPPERCASE_WORDS.has(upper)) {
    return token.replace(stripped, upper)
  }

  const lower = token.toLowerCase()
  if (!isFirst && LOWERCASE_WORDS.has(lower)) {
    return lower
  }

  // Handle hyphenated or slash-separated words (e.g., "Vila-Nova", "Aliança/Acre")
  if (token.includes('-') || token.includes('/')) {
    const sep = token.includes('-') ? '-' : '/'
    return token
      .split(sep)
      .map((part, idx) => titleCaseToken(part, isFirst && idx === 0))
      .join(sep)
  }

  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

export function toPortugueseTitleCase(text: string): string {
  const collapsed = text.replaceAll(/\s+/g, ' ').trim()
  if (!collapsed) return ''
  return collapsed
    .split(' ')
    .map((word, idx) => titleCaseToken(word, idx === 0))
    .join(' ')
}

export function normalizePhone(raw: string): string | null {
  let digits = raw.replaceAll(/\D/g, '')
  if (!digits) return null
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    digits = digits.slice(2)
  }
  if (digits.startsWith('0') && (digits.length === 11 || digits.length === 12)) {
    digits = digits.slice(1)
  }
  if (digits.length < 10 || digits.length > 11) return null
  // Reject all-same-digit fake phones (e.g., 0000000000)
  if (/^(\d)\1+$/.test(digits)) return null
  return digits
}

export function normalizeEmail(raw: string): string | null {
  const first = raw.split(/[;,\s]+/)[0]?.trim().toLowerCase() ?? ''
  if (!first || !EMAIL_REGEX.test(first)) return null
  return first
}

export function normalizeWebsite(raw: string): string | null {
  const trimmed = raw.trim().replaceAll(/\s+/g, '')
  if (!trimmed || trimmed.length < 4 || !trimmed.includes('.')) return null
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const url = new URL(candidate)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.username || url.password) return null
    if (!url.hostname.includes('.') || url.hostname.startsWith('.') || url.hostname.endsWith('.')) return null
    return url.toString().replace(/\/$/, '')
  } catch {
    return null
  }
}

export function normalizeCep(raw: string): string | null {
  const digits = raw.replaceAll(/\D/g, '')
  if (digits.length !== 8 || /^0+$/.test(digits)) return null
  return digits
}

const NUMBER_PREFIX_REGEX = /^(?:n[uú]mero\s+|n[º°ª.]\s*|n\s+|#\s*)/i
const HOUSE_NUMBER_TOKEN_REGEX = /^(\d+(?:-[A-Za-z0-9]+|[A-Za-z]{1,2}|\/\d+)?)(?:\b|\s|$|,)/
const PLOT_VALUE = '(?:\\d+[A-Za-z0-9/-]*|[A-Za-z]\\d+[A-Za-z0-9/-]*|[A-Za-z](?![A-Za-zÀ-ÿ]))'
const PLOT_TERM = `(?:(?:qd|lt|conj)\\.\\s*${PLOT_VALUE}|(?:qd|lt)\\d+[A-Za-z0-9/-]*|(?:qd|quadra|lt|lotes?|ch[áa]cara|[áa]rea\\s+especial|conj|conjunto)\\s+${PLOT_VALUE})`
const PLOT_EXTRA_TERM = `(?:${PLOT_TERM}|(?:bl\\.?|bloco|casa|e)\\s+${PLOT_VALUE})`
const PLOT_SEGMENT_REGEX = new RegExp(`^(${PLOT_TERM}(?:\\s+${PLOT_EXTRA_TERM})*)(?:\\s|$|,|;)`, 'i')

function extractValidHouseNumber(candidate: string): string | null {
  const stripped = candidate
    .replace(NUMBER_PREFIX_REGEX, '')
    .trim()
    .replace(/^(\d{1,3})\.(\d{3})(?!\d)/, '$1$2')
  const match = HOUSE_NUMBER_TOKEN_REGEX.exec(stripped)
  if (!match) return null
  const token = match[1].toUpperCase()
  const leadingDigits = /^\d+/.exec(token)?.[0] ?? '0'
  if (/^0+$/.test(leadingDigits) || leadingDigits.length > 6) return null
  return token
}

function normalizePlotIdentifier(rawPlot: string): string {
  const normalized = rawPlot
    .replace(/\b(qd|lt|conj)\.(?=[A-Za-z0-9])/gi, '$1. ')
    .replace(/\b(qd|lt)(\d)/gi, '$1. $2')
    .replaceAll(/-\s+/g, ' ')
    .replaceAll(/\s+-\s*/g, ' ')
    .replaceAll(/,/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim()
  return toPortugueseTitleCase(normalized)
}

function extractPlotFromSegments(segments: readonly string[]): { street: string; houseNumber: string } | null {
  for (let i = 1; i < segments.length; i++) {
    const firstMatch = PLOT_SEGMENT_REGEX.exec(segments[i])
    if (!firstMatch) continue

    const parts = [firstMatch[1].trim()]
    for (let j = i + 1; j < segments.length; j++) {
      const nextMatch = PLOT_SEGMENT_REGEX.exec(segments[j])
      if (!nextMatch) break
      parts.push(nextMatch[1].trim())
    }

    const street = segments.slice(0, i).join(' ').trim()
    const houseNumber = normalizePlotIdentifier(parts.join(' '))
    if (street.length >= 2 && houseNumber.length <= 48) {
      return { street, houseNumber }
    }
  }
  return null
}

/**
 * Extracts and validates street + numeric house number (or official Brazilian Quadra/Lote identifier).
 * Handles double commas (e.g. `Av. Ceará,, 3604`), `n.` / `nº` / `n°` / `número` prefixes,
 * trailing complements (`Rua X, n. 61, Sala 2`), Quadra/Lote plots, and space-separated numbers.
 * Rejects missing street, S/N, 0 / 000, or absent house numbers.
 */
export function parseStreetAndNumber(raw: string): { ok: true; street: string; houseNumber: string } | { ok: false; reason: string } {
  const cleaned = raw
    .replaceAll(/\s+/g, ' ')
    .replaceAll(/,+/g, ',') // collapse CBN empty-complement double commas `,,`
    .replace(/^\d{1,4}\s*,\s*(?=[A-Za-zÀ-ÿ])/, '') // drop stray leading code prefix like "001, Rua..."
    .trim()

  if (!cleaned) return { ok: false, reason: 'empty_street_and_number' }
  if (/\b(?:s\/?n[º°]?|sem\s+n[uú]mero)\b/i.test(cleaned)) {
    return { ok: false, reason: 'house_number_sn' }
  }

  let street = ''
  let houseNumber: string | null = null

  if (cleaned.includes(',')) {
    const segments = cleaned
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)

    // Prefer numeric house numbers first (e.g., "Lot. Sta. Maria Madalena, Qd. D, 35")
    for (let i = 1; i < segments.length; i++) {
      const candidate = extractValidHouseNumber(segments[i])
      if (candidate) {
        street = segments.slice(0, i).join(' ').trim()
        houseNumber = candidate
        break
      }
    }

    if (!houseNumber) {
      const plot = extractPlotFromSegments(segments)
      if (plot) {
        street = plot.street
        houseNumber = plot.houseNumber
      }
    }

    if (!houseNumber && segments.length >= 2) {
      // Check if segment[1] explicitly had 0 / 000
      const seg1 = segments[1].replace(NUMBER_PREFIX_REGEX, '').trim()
      if (/^0+(?:\b|\s|$)/.test(seg1)) {
        return { ok: false, reason: 'zero_or_invalid_house_number' }
      }
      return { ok: false, reason: 'invalid_house_number' }
    }
  } else {
    // Fallback without comma: "Av. Nossa Sra. de Lourdes 1006", "R. Rio Surubim Nº 33",
    // "Av. Brasil 30.951", or explicit prefix with trailing complement ("Rua X nº 89 térreo")
    const trailingMatch =
      /^(.+?)\s+(?:n[uú]mero\s+|n[º°ª.]\s*|#\s*)?(\d{1,3}\.\d{3}|\d+(?:-[A-Za-z0-9]+|[A-Za-z]{1,2}|\/\d+)?)$/i.exec(
        cleaned,
      ) ??
      /^(.+?)\s+(?:n[uú]mero\s+|n[º°ª.]\s*)(\d{1,3}\.\d{3}|\d+(?:-[A-Za-z0-9]+|[A-Za-z]{1,2}|\/\d+)?)(?:\s+.+)?$/i.exec(
        cleaned,
      )
    if (trailingMatch) {
      street = trailingMatch[1].trim()
      houseNumber = extractValidHouseNumber(trailingMatch[2])
      if (!houseNumber) {
        return { ok: false, reason: 'zero_or_invalid_house_number' }
      }
    } else {
      const trailingPlotRegex = new RegExp(`^(.+?)\\s+(${PLOT_TERM}(?:\\s+${PLOT_EXTRA_TERM})*)$`, 'i')
      const plotMatch = trailingPlotRegex.exec(cleaned)
      if (!plotMatch) {
        return { ok: false, reason: 'missing_house_number' }
      }
      street = plotMatch[1].trim()
      houseNumber = normalizePlotIdentifier(plotMatch[2])
    }
  }

  if (!houseNumber) {
    return { ok: false, reason: 'missing_house_number' }
  }

  const safeStreet = toPortugueseTitleCase(street.replaceAll(/,/g, ' ').replaceAll(/\s+-\s+/g, ' '))
  if (!safeStreet || safeStreet.length < 2) {
    return { ok: false, reason: 'invalid_street' }
  }

  return { ok: true, street: safeStreet, houseNumber }
}

function sanitizeAddressSegment(text: string): string {
  return toPortugueseTitleCase(
    text
      .replaceAll(/,/g, ' ')
      .replaceAll(/\s+-\s+/g, ' ')
      .replace(/^[-\s]+|[-\s]+$/g, '')
      .replaceAll(/\s+/g, ' ')
      .trim(),
  )
}

function sanitizeNeighborhood(text: string): string {
  const withoutGluedDigits = text.trim().replace(/([A-Za-zÀ-ÿ])\d+$/u, '$1')
  return sanitizeAddressSegment(withoutGluedDigits)
}

export function cleanAndStandardizeChurch(
  raw: RawChurchRecord,
): { ok: true; record: CleanedChurchRecord } | { ok: false; reason: string; raw: RawChurchRecord } {
  const rawNameTrimmed = raw.rawName.replaceAll(/\s+/g, ' ').trim()
  if (!rawNameTrimmed || rawNameTrimmed.length < 3 || JUNK_NAMES.has(rawNameTrimmed.toUpperCase())) {
    return { ok: false, reason: 'invalid_or_junk_name', raw }
  }

  const uf = raw.rawState.trim().toUpperCase()
  if (!isValidBrazilianUf(uf)) {
    return { ok: false, reason: 'invalid_uf', raw }
  }

  const city = sanitizeAddressSegment(raw.rawCity)
  if (!city || city.length < 2) {
    return { ok: false, reason: 'missing_city', raw }
  }

  const parsedStreet = parseStreetAndNumber(raw.rawStreetAndNumber)
  if (!parsedStreet.ok) {
    return { ok: false, reason: parsedStreet.reason, raw }
  }

  const neighborhoodRaw = sanitizeNeighborhood(raw.rawNeighborhood)
  const neighborhood = neighborhoodRaw.length >= 2 ? neighborhoodRaw : null

  const name = toPortugueseTitleCase(rawNameTrimmed.replaceAll(/\s*\/\s*/g, ' / '))
  const address = neighborhood
    ? `${parsedStreet.street}, ${parsedStreet.houseNumber} - ${neighborhood}, ${city} - ${uf}`
    : `${parsedStreet.street}, ${parsedStreet.houseNumber} - ${city} - ${uf}`

  const publicId = deterministicChurchPublicId(raw.denomination, raw.sourceId)

  return {
    ok: true,
    record: {
      publicId,
      name,
      denomination: raw.denomination,
      address,
      street: parsedStreet.street,
      houseNumber: parsedStreet.houseNumber,
      neighborhood,
      city,
      uf,
      cep: normalizeCep(raw.rawCep),
      phone: normalizePhone(raw.rawPhone),
      email: normalizeEmail(raw.rawEmail),
      website: normalizeWebsite(raw.rawWebsite),
      sourceUrl: raw.sourceUrl,
      sourceId: raw.sourceId,
    },
  }
}

function normKey(value: string): string {
  return value
    .normalize('NFD')
    .replaceAll(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replaceAll(/\s+/g, ' ')
}

export function deduplicateCleanedChurches(records: CleanedChurchRecord[]): {
  unique: CleanedChurchRecord[]
  duplicates: CleanedChurchRecord[]
} {
  const unique: CleanedChurchRecord[] = []
  const duplicates: CleanedChurchRecord[] = []
  const seenSourceIds = new Set<string>()
  const seenNameAddress = new Set<string>()

  for (const record of records) {
    const srcKey = `${record.denomination}::${record.sourceId}`
    const naKey = `${normKey(record.name)}::${normKey(record.address)}`
    if (seenSourceIds.has(srcKey) || seenNameAddress.has(naKey)) {
      duplicates.push(record)
      continue
    }
    seenSourceIds.add(srcKey)
    seenNameAddress.add(naKey)
    unique.push(record)
  }

  return { unique, duplicates }
}

export function cleanBatch(rawRecords: RawChurchRecord[]): {
  cleaned: CleanedChurchRecord[]
  rejected: RejectedChurchRecord[]
  duplicates: CleanedChurchRecord[]
} {
  const valid: CleanedChurchRecord[] = []
  const rejected: RejectedChurchRecord[] = []

  for (const raw of rawRecords) {
    const res = cleanAndStandardizeChurch(raw)
    if (res.ok) {
      valid.push(res.record)
    } else {
      rejected.push({ reason: res.reason, raw })
    }
  }

  const { unique, duplicates } = deduplicateCleanedChurches(valid)
  return { cleaned: unique, rejected, duplicates }
}
