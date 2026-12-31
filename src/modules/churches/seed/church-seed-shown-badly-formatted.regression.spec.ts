import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { isWithinBrazilBounds, loadSeedChurchesFromDir } from './church-seed-loader'

/**
 * Regression: **church names and addresses were shown badly formatted.**
 *
 * The seeded list reached people as-is: "igreja batista carisma" / "r. atílio
 * vivacqua…" were all lowercase, "PRIMEIRA IGREJA BATISTA TANGUA" all caps,
 * "001, R. Prof. Lara Vilela, 140…" carried a stray prefix, and addresses mixed
 * "Niterói/RJ", "Niterói - RJ" and trailing CEPs. Found by the frontend's
 * real-backend suite. Defect: bad church seed data (2026-10-25).
 *
 * Extended for national datasets (`prisma/seed-data/{ipb,cbn,manual}.json`):
 * accepts either `Rua, nº - Bairro, Cidade - UF` or `Rua, nº - Cidade - UF`
 * (when neighborhood is absent), with optional alphanumeric house suffixes like
 * `123A` or `123-B`.
 */
const ADDRESS_FORMAT =
  /^[^,]+, (?:\d+[A-Za-z0-9/-]*|(?:Qd\.?|Quadra|Lt\.?|Lotes?|Ch[áa]cara|[ÁA]rea Especial|Conj\.?|Conjunto) [A-Za-zÀ-ÿ0-9/.]+(?:-[A-Za-zÀ-ÿ0-9/.]+)?(?: [A-Za-zÀ-ÿ0-9/.]+(?:-[A-Za-zÀ-ÿ0-9/.]+)?)*) - (?:[^,]+, )?(?:[^,-]|-(?!\s))+ - [A-Z]{2}$/
const PLACEHOLDER_ADDRESS_TEXT = /\b(?:n[aã]o\s+consta|sem\s+bairro|indefinido)\b/i
const UUID_FORMAT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SEED_DATA_DIR = path.resolve(process.cwd(), 'prisma/seed-data')

function isShouting(text: string): boolean {
  return text === text.toUpperCase()
}

function isWhispering(text: string): boolean {
  return text === text.toLowerCase()
}

describe('Regression: church names and addresses were shown badly formatted', () => {
  it('enforces cased names, normalized addresses, valid UUIDs, and Brazil bounds across all seed JSONs', async () => {
    const churches = await loadSeedChurchesFromDir(SEED_DATA_DIR)
    expect(churches.length).toBeGreaterThan(0)

    const seenIds = new Set<string>()
    const failures: string[] = []
    for (const church of churches) {
      if (isShouting(church.name) || isWhispering(church.name)) {
        failures.push(`Bad name casing: ${church.name}`)
      }
      if (!ADDRESS_FORMAT.test(church.address)) {
        failures.push(`Bad address format for ${church.name}: ${church.address}`)
      }
      if (PLACEHOLDER_ADDRESS_TEXT.test(church.address)) {
        failures.push(`Placeholder neighborhood in ${church.name}: ${church.address}`)
      }
      if (church.website) {
        const parsed = new URL(church.website)
        if (parsed.username !== '') {
          failures.push(`Email leaked into website for ${church.name}`)
        }
      }
      if (!UUID_FORMAT.test(church.publicId)) {
        failures.push(`Invalid UUID for ${church.name}: ${church.publicId}`)
      }
      if (seenIds.has(church.publicId)) {
        failures.push(`Duplicate publicId: ${church.publicId}`)
      }
      seenIds.add(church.publicId)
      if (!isWithinBrazilBounds(church.lat, church.lon)) {
        failures.push(`Out of Brazil bounds: ${church.name}`)
      }
    }
    expect(failures).toEqual([])
  }, 30_000)

  it('rejects every defect it was written for', () => {
    for (const broken of [
      'r. atílio vivacqua, 101 - jardim américa, rio de janeiro - rj',
      '001, R. Prof. Lara Vilela, 140 - São Domingos, Niterói - RJ',
      'R. Sete Cruzes, 17 - Rio do Ouro - Niterói/RJ',
      'Av. Meriti, 2470 - Vila da Penha, Rio de Janeiro - RJ, 21211-006',
    ]) {
      expect(broken).not.toMatch(ADDRESS_FORMAT)
    }
    expect(isWhispering('igreja batista carisma')).toBe(true)
    expect(isShouting('PRIMEIRA IGREJA BATISTA TANGUA')).toBe(true)
  })
})
