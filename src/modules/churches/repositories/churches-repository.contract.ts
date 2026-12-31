import { describe, it, expect, beforeEach } from 'vitest'
import { ChurchesRepository } from '@modules/churches/repositories/churches-repository.interface'
import { isOk, isErr } from '@common/utils/result'
import { ChurchNotFoundError } from '@modules/churches/errors/church-not-found-error'

/**
 * The behaviour every `ChurchesRepository` must exhibit, run against **both**
 * the Prisma implementation and the in-memory double.
 *
 * This exists because of D19 and D20: twice, the double and production quietly
 * disagreed, and twice a passing unit test was asserting the double's fiction
 * rather than the system's behaviour — a 50km radius that only the double
 * applied, and a duplicate check that was `AND` in the double and `OR` in the
 * SQL. Reading the SQL and matching it by hand is what produced those bugs in
 * the first place, so alignment is now executed rather than asserted in prose.
 *
 * Scenarios here must be expressible against a real database *and* an array, so
 * they cover the observable contract only — never SQL specifics.
 */
export interface ChurchesRepositoryUnderTest {
  /** A clean repository. Implementations truncate or re-instantiate as needed. */
  create: () => Promise<ChurchesRepository> | ChurchesRepository
}

const BASE = {
  name: 'Igreja Central',
  denomination: 'IPB',
  address: 'Av Paulista, 1000 - Bela Vista, São Paulo - SP',
  phone: '1133334444',
  email: 'contato@ipbcentral.org.br',
  website: 'https://ipbcentral.org.br',
  sourceUrl: 'https://www.icalvinus.app/consulta_ipb/anuario_igrejas.html',
  sourceId: null as string | null,
  lat: -23.5505,
  lon: -46.6333,
}

export function describeChurchesRepositoryContract(label: string, setup: ChurchesRepositoryUnderTest): void {
  describe(`ChurchesRepository contract — ${label}`, () => {
    let repository: ChurchesRepository

    beforeEach(async () => {
      repository = await setup.create()
    })

    async function seed(overrides: Partial<typeof BASE> = {}) {
      const result = await repository.createChurch({ ...BASE, ...overrides })
      expect(isOk(result)).toBe(true)
    }

    describe('findByParams — the duplicate check', () => {
      it('matches when both name and address match, ignoring casing and surrounding whitespace', async () => {
        await seed()

        const found = await repository.findByParams({
          name: '  igreja central  ',
          address: '  AV PAULISTA, 1000 - BELA VISTA, SÃO PAULO - SP ',
        })

        expect(isOk(found)).toBe(true)
        if (isOk(found)) expect(found.value).not.toBeNull()
      })

      it('allows two churches with the same name at different addresses (e.g., different cities)', async () => {
        await seed()

        const found = await repository.findByParams({
          name: BASE.name,
          address: 'Rua XV de Novembro, 200 - Centro, Curitiba - PR',
        })

        expect(isOk(found)).toBe(true)
        if (isOk(found)) expect(found.value).toBeNull()
      })

      it('allows two churches with different names at the same address or coordinates', async () => {
        await seed()

        const found = await repository.findByParams({
          name: 'Um Nome Totalmente Diferente',
          address: BASE.address,
        })

        expect(isOk(found)).toBe(true)
        if (isOk(found)) expect(found.value).toBeNull()
      })

      it('returns null — not an error — when nothing matches', async () => {
        await seed()

        const found = await repository.findByParams({ name: 'Inexistente', address: 'Rua X, 1' })

        expect(isOk(found)).toBe(true)
        if (isOk(found)) expect(found.value).toBeNull()
      })
    })

    describe('findByName', () => {
      it('finds a church regardless of casing', async () => {
        await seed()

        const found = await repository.findByName('IGREJA CENTRAL')

        expect(isOk(found)).toBe(true)
        if (isOk(found)) expect(found.value?.name).toBe(BASE.name)
      })

      it('finds a church with surrounding whitespace trimmed', async () => {
        await seed()

        const found = await repository.findByName('  Igreja Central ')

        if (isOk(found)) expect(found.value).not.toBeNull()
      })

      it('does not match on a partial name', async () => {
        await seed()

        const found = await repository.findByName('Igreja')

        expect(isOk(found)).toBe(true)
        if (isOk(found)) expect(found.value).toBeNull()
      })

      it('returns null for an unknown name', async () => {
        const found = await repository.findByName('Inexistente')

        expect(isOk(found)).toBe(true)
        if (isOk(found)) expect(found.value).toBeNull()
      })
    })

    describe('findNearest', () => {
      it('orders results nearest first', async () => {
        await seed({ name: 'Distante', lat: -23.65, lon: -46.73 })
        await seed({ name: 'Perto', lat: -23.5506, lon: -46.6334 })

        const found = await repository.findNearest({ userLat: BASE.lat, userLon: BASE.lon })

        expect(isOk(found)).toBe(true)
        if (isOk(found)) {
          expect(found.value.map((church) => church.name)).toEqual(['Perto', 'Distante'])
        }
      })

      it('applies no distance cut-off of its own (D19)', async () => {
        // The cap lives after routing, on real travelled distance. This layer
        // must keep returning the geometrically nearest candidates.
        await seed({ name: 'Perto', lat: -23.5506, lon: -46.6334 })
        await seed({ name: 'Muito Distante', lat: -24.5, lon: -47.5 })

        const found = await repository.findNearest({ userLat: BASE.lat, userLon: BASE.lon })

        if (isOk(found)) {
          expect(found.value).toHaveLength(2)
          expect(found.value[1].distanceMeters).toBeGreaterThan(50_000)
        }
      })

      it('honours the requested limit', async () => {
        await seed({ name: 'A', lat: -23.551, lon: -46.633 })
        await seed({ name: 'B', lat: -23.552, lon: -46.633 })
        await seed({ name: 'C', lat: -23.553, lon: -46.633 })

        const found = await repository.findNearest({ userLat: BASE.lat, userLon: BASE.lon, limit: 2 })

        if (isOk(found)) expect(found.value).toHaveLength(2)
      })

      it('reports metres and kilometres consistently', async () => {
        await seed({ name: 'Perto', lat: -23.5605, lon: -46.6333 })

        const found = await repository.findNearest({ userLat: BASE.lat, userLon: BASE.lon })

        if (isOk(found)) {
          const [church] = found.value
          expect(church.distanceMeters).toBeGreaterThan(0)
          expect(church.distanceKm).toBeCloseTo(church.distanceMeters / 1000, 6)
        }
      })

      it('returns an empty list when there are no churches', async () => {
        const found = await repository.findNearest({ userLat: BASE.lat, userLon: BASE.lon })

        expect(isOk(found)).toBe(true)
        if (isOk(found)) expect(found.value).toEqual([])
      })

      it('accepts a query ceiling without changing the answer', async () => {
        await seed({ name: 'Perto', lat: -23.5506, lon: -46.6334 })

        const found = await repository.findNearest({
          userLat: BASE.lat,
          userLon: BASE.lon,
          timeoutMs: 5_000,
        })

        expect(isOk(found)).toBe(true)
        if (isOk(found)) expect(found.value).toHaveLength(1)
      })
    })

    describe('createChurch', () => {
      it('assigns a public id and persists denomination, contact fields, and source identity', async () => {
        const created = await repository.createChurch({ ...BASE, sourceId: 'ipb-001' })

        expect(isOk(created)).toBe(true)
        if (isOk(created)) {
          expect(created.value.publicId).toBeTruthy()
          expect(created.value.denomination).toBe('IPB')
          expect(created.value.phone).toBe('1133334444')
          expect(created.value.email).toBe('contato@ipbcentral.org.br')
          expect(created.value.website).toBe('https://ipbcentral.org.br')
          expect(created.value.sourceUrl).toBe('https://www.icalvinus.app/consulta_ipb/anuario_igrejas.html')
          expect(created.value.sourceId).toBe('ipb-001')

          const found = await repository.findByName(BASE.name)
          if (isOk(found)) expect(found.value?.publicId).toBe(created.value.publicId)
        }
      })

      it('defaults denomination to OTHER and optional metadata to null when omitted', async () => {
        const created = await repository.createChurch({
          name: 'Igreja Local',
          address: 'Rua Flores, 10 - Centro, Niterói - RJ',
          lat: -22.9,
          lon: -43.1,
        })

        expect(isOk(created)).toBe(true)
        if (isOk(created)) {
          expect(created.value.denomination).toBe('OTHER')
          expect(created.value.phone).toBeNull()
          expect(created.value.email).toBeNull()
          expect(created.value.website).toBeNull()
          expect(created.value.sourceUrl).toBeNull()
          expect(created.value.sourceId).toBeNull()
        }
      })

      it('allows two churches with the same name in different addresses and carries public metadata in findNearest', async () => {
        const first = await repository.createChurch({
          ...BASE,
          address: 'Rua A, 10 - Centro, São Paulo - SP',
          lat: -23.5506,
          lon: -46.6334,
        })
        const second = await repository.createChurch({
          ...BASE,
          denomination: 'CBN',
          address: 'Rua B, 20 - Centro, Curitiba - PR',
          phone: null,
          email: null,
          website: null,
          lat: -25.4284,
          lon: -49.2733,
        })

        expect(isOk(first)).toBe(true)
        expect(isOk(second)).toBe(true)

        const nearest = await repository.findNearest({ userLat: -23.5505, userLon: -46.6333, limit: 2 })
        expect(isOk(nearest)).toBe(true)
        if (isOk(nearest)) {
          expect(nearest.value).toHaveLength(2)
          expect(nearest.value[0].denomination).toBe('IPB')
          expect(nearest.value[0].phone).toBe('1133334444')
          expect(nearest.value[0].email).toBe('contato@ipbcentral.org.br')
          expect(nearest.value[0].website).toBe('https://ipbcentral.org.br')
          expect(nearest.value[1].denomination).toBe('CBN')
          expect(nearest.value[1].phone).toBeNull()
        }
      })
    })

    describe('deleteChurchByPublicId', () => {
      it('removes the church and returns the row that went', async () => {
        const created = await repository.createChurch(BASE)
        const publicId = isOk(created) ? created.value.publicId : ''

        const deleted = await repository.deleteChurchByPublicId(publicId)

        expect(isOk(deleted)).toBe(true)
        if (isOk(deleted)) expect(deleted.value.publicId).toBe(publicId)

        const found = await repository.findByName(BASE.name)
        if (isOk(found)) expect(found.value).toBeNull()
      })

      it('reports not-found for an unknown public id', async () => {
        const deleted = await repository.deleteChurchByPublicId('does-not-exist')

        expect(isErr(deleted)).toBe(true)
        if (isErr(deleted)) expect(deleted.error).toBeInstanceOf(ChurchNotFoundError)
      })
    })
  })
}
