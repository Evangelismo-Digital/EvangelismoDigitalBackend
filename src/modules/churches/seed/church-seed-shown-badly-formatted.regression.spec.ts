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
    for (const church of churches) {
      expect(isShouting(church.name) || isWhispering(church.name), `Bad name casing: ${church.name}`).toBe(false)
      expect(church.address, `Bad address format for ${church.name}: ${church.address}`).toMatch(ADDRESS_FORMAT)
      expect(church.address, `Placeholder neighborhood in ${church.name}: ${church.address}`).not.toMatch(
        PLACEHOLDER_ADDRESS_TEXT,
      )
      if (church.website) {
        const parsed = new URL(church.website)
        expect(parsed.username, `Email leaked into website for ${church.name}`).toBe('')
      }
      expect(church.publicId).toMatch(UUID_FORMAT)
      expect(seenIds.has(church.publicId)).toBe(false)
      seenIds.add(church.publicId)
      expect(isWithinBrazilBounds(church.lat, church.lon), `Out of Brazil bounds: ${church.name}`).toBe(true)
    }
  })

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
