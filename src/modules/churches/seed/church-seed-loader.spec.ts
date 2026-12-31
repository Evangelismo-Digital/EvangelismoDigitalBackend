import { describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  ChurchSeedRecord,
  deduplicateSeedChurches,
  deterministicChurchPublicId,
  isWithinBrazilBounds,
  loadSeedChurchesFromDir,
  validateSeedChurches,
} from './church-seed-loader'

function sampleRecord(overrides: Partial<ChurchSeedRecord> = {}): ChurchSeedRecord {
  return {
    publicId: deterministicChurchPublicId('IPB', 'sample-1'),
    name: '1ª Igreja Presbiteriana de Barretos',
    denomination: 'IPB',
    address: 'Rua 22, 631 - Centro, Barretos - SP',
    phone: '1733222729',
    email: 'primeiraipbbarretos@gmail.com',
    website: 'https://ipbarretos.com.br',
    sourceUrl: 'https://www.icalvinus.app/consulta_ipb/anuario_igrejas.html',
    sourceId: 'sample-1',
    lat: -20.5580218,
    lon: -48.5703365,
    ...overrides,
  }
}

describe('church-seed-loader', () => {
  describe('deterministicChurchPublicId', () => {
    it('generates a stable RFC 9562 UUIDv8 for the same denomination and sourceId', () => {
      const a = deterministicChurchPublicId('CBN', '2270')
      const b = deterministicChurchPublicId('CBN', '2270')
      const c = deterministicChurchPublicId('IPB', '2270')

      expect(a).toBe(b)
      expect(a).not.toBe(c)
      expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    })
  })

  describe('isWithinBrazilBounds', () => {
    it('accepts coordinates inside Brazil and rejects coordinates outside Brazil', () => {
      expect(isWithinBrazilBounds(-22.9068, -43.1729)).toBe(true)
      expect(isWithinBrazilBounds(-3.119, -60.0217)).toBe(true)
      expect(isWithinBrazilBounds(0, 0)).toBe(false)
      expect(isWithinBrazilBounds(40.7128, -74.006)).toBe(false)
      expect(isWithinBrazilBounds(Number.NaN, -46.6)).toBe(false)
    })
  })

  describe('deduplicateSeedChurches', () => {
    it('keeps official IPB/CBN records ahead of manual fallback within 75m and collapses same-denomination primary duplicates within 25m', () => {
      const cbnOfficial = sampleRecord({
        publicId: deterministicChurchPublicId('CBN', '1170'),
        name: '1ª Igreja Batista Nacional de Jardim América',
        denomination: 'CBN',
        address: 'Rua Atílio Vivacqua, 101 - Jardim America, Rio de Janeiro - RJ',
        phone: '21988742760',
        sourceUrl: 'https://www.membrosweb.com.br/SBN/form.jsp?sys=SBN&formID=464570337',
        sourceId: '1170',
        lat: -22.8057115,
        lon: -43.3244558,
      })

      const cbnSameSpotDup = sampleRecord({
        publicId: deterministicChurchPublicId('CBN', '9999'),
        name: 'Igreja Batista Nacional Jardim America Duplicada',
        denomination: 'CBN',
        address: 'Rua Atílio Vivacqua, 101 - Jardim América, Rio de Janeiro - RJ',
        sourceUrl: 'https://www.membrosweb.com.br/SBN/form.jsp?sys=SBN&formID=464570337',
        sourceId: '9999',
        lat: -22.80572,
        lon: -43.32446,
      })

      const manualFallback = sampleRecord({
        publicId: '71b1d3a3-e39a-4b9b-a737-a5af7da4ac3a',
        name: 'Igreja Batista Carisma',
        denomination: 'OTHER',
        address: 'R. Atílio Vivacqua, 101 - Jardim América, Rio de Janeiro - RJ',
        phone: null,
        email: null,
        website: null,
        sourceUrl: null,
        sourceId: null,
        lat: -22.8058071,
        lon: -43.3244839,
      })

      const manualUnique = sampleRecord({
        publicId: '019c0bb1-3e0c-7878-8676-f0cb66158ae1',
        name: 'Primeira Igreja Batista em Vila da Penha | PIBVP',
        denomination: 'OTHER',
        address: 'Av. Meriti, 2470 - Vila da Penha, Rio de Janeiro - RJ',
        sourceUrl: null,
        sourceId: null,
        lat: -22.8384905,
        lon: -43.3103337,
      })

      const merged = deduplicateSeedChurches([cbnOfficial, cbnSameSpotDup], [manualFallback, manualUnique])

      expect(merged).toHaveLength(2)
      expect(merged.map((c) => c.publicId)).toEqual([cbnOfficial.publicId, manualUnique.publicId])
    })

    it('keeps two identically named churches in different cities', () => {
      const sp = sampleRecord({
        publicId: deterministicChurchPublicId('IPB', 'central-sp'),
        name: 'Igreja Presbiteriana Central',
        address: 'Rua A, 10 - Centro, São Paulo - SP',
        sourceId: 'central-sp',
        lat: -23.55,
        lon: -46.63,
      })
      const pr = sampleRecord({
        publicId: deterministicChurchPublicId('IPB', 'central-pr'),
        name: 'Igreja Presbiteriana Central',
        address: 'Rua B, 20 - Centro, Curitiba - PR',
        sourceId: 'central-pr',
        lat: -25.43,
        lon: -49.27,
      })

      const merged = deduplicateSeedChurches([sp, pr], [])

      expect(merged).toHaveLength(2)
    })
  })

  describe('validateSeedChurches', () => {
    it('rejects records with coordinates outside Brazil bounds', () => {
      expect(() => validateSeedChurches([sampleRecord({ lat: 48.8566, lon: 2.3522 })])).toThrow(/Brazil bounds/i)
    })

    it('rejects duplicate publicIds', () => {
      const a = sampleRecord()
      const b = sampleRecord({ address: 'Rua Outra, 99 - Centro, Barretos - SP', sourceId: 'sample-2' })

      expect(() => validateSeedChurches([a, b])).toThrow(/duplicate publicId/i)
    })
  })

  describe('loadSeedChurchesFromDir', () => {
    it('loads ipb.json, cbn.json, uiecb.json, cieadespel.json, and holiness.json as primary and manual.json as fallback, validating all entries', async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'church-seed-test-'))
      try {
        await writeFile(path.join(dir, 'ipb.json'), JSON.stringify([sampleRecord()]))
        await writeFile(
          path.join(dir, 'cbn.json'),
          JSON.stringify([
            sampleRecord({
              publicId: deterministicChurchPublicId('CBN', '2270'),
              name: 'Igreja Batista Nacional Nova Aliança',
              denomination: 'CBN',
              address: 'Rua José de Araújo, 183 - Chico Mendes, Rio Branco - AC',
              sourceUrl: 'https://www.membrosweb.com.br/SBN/form.jsp?sys=SBN&formID=464570337',
              sourceId: '2270',
              lat: -9.974,
              lon: -67.81,
            }),
          ]),
        )
        await writeFile(
          path.join(dir, 'uiecb.json'),
          JSON.stringify([
            sampleRecord({
              publicId: deterministicChurchPublicId('UIECB', '442870'),
              name: '1ª IEC da Avenida Brasil',
              denomination: 'UIECB',
              address: 'Avenida Brasil, 30951 - Padre Miguel, Rio de Janeiro - RJ',
              sourceUrl: 'https://uiecb.com.br/igrejas',
              sourceId: '442870',
              lat: -22.874,
              lon: -43.449,
            }),
          ]),
        )
        await writeFile(
          path.join(dir, 'cieadespel.json'),
          JSON.stringify([
            sampleRecord({
              publicId: deterministicChurchPublicId('CIEADESPEL', 'ad-apucarana-pr'),
              name: 'AD Apucarana',
              denomination: 'CIEADESPEL',
              address: 'Rua Adão Fabene, 1800 - Vila Regina, Apucarana - PR',
              sourceUrl: 'https://cieadespel.com.br/igrejas-filiadas/ad-apucarana-pr/',
              sourceId: 'ad-apucarana-pr',
              lat: -23.551,
              lon: -51.461,
            }),
          ]),
        )
        await writeFile(
          path.join(dir, 'holiness.json'),
          JSON.stringify([
            sampleRecord({
              publicId: deterministicChurchPublicId('HOLINESS', 'am-igreja-evangelica-holiness-manaus'),
              name: 'Igreja Evangélica Holiness Manaus',
              denomination: 'HOLINESS',
              address: 'Rua Major Gabriel, 2176 - Adrianópolis, Manaus - AM',
              sourceUrl: 'https://www.holiness.org.br/busca-igreja/',
              sourceId: 'am-igreja-evangelica-holiness-manaus',
              lat: -3.112,
              lon: -60.015,
            }),
          ]),
        )
        await writeFile(path.join(dir, 'manual.json'), JSON.stringify([]))

        const loaded = await loadSeedChurchesFromDir(dir)

        expect(loaded).toHaveLength(5)
        expect(loaded.map((c) => c.denomination)).toEqual(['IPB', 'CBN', 'UIECB', 'CIEADESPEL', 'HOLINESS'])
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    })
  })
})
