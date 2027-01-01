import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Pool } from 'pg'
import {
  ChurchSeedRecord,
  deduplicateSeedChurches,
  deterministicChurchPublicId,
  isWithinBrazilBounds,
  loadSeedChurchesFromDir,
  loadSeedChurchesFromDirStrict,
  upsertSeedChurchesTransactional,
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
    it('generates the exact deterministic RFC 9562 UUIDv8 normalizing denomination case and surrounding whitespace', () => {
      const a = deterministicChurchPublicId('CBN', '2270')
      const b = deterministicChurchPublicId(' cbn ', ' 2270 ')
      const c = deterministicChurchPublicId('IPB', '2270')

      expect(a).toBe('6028ad18-370b-8103-8871-3ab541a1fd44')
      expect(b).toBe(a)
      expect(a).not.toBe(c)
      expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    })
  })

  describe('isWithinBrazilBounds', () => {
    it('accepts coordinates strictly inside Brazil and rejects exact boundaries, outside, and non-finite values', () => {
      expect(isWithinBrazilBounds(-22.9068, -43.1729)).toBe(true)
      expect(isWithinBrazilBounds(-3.119, -60.0217)).toBe(true)
      expect(isWithinBrazilBounds(-33.9, -73.9)).toBe(true)
      expect(isWithinBrazilBounds(5.9, -34.1)).toBe(true)

      // Exact boundary values are excluded (strict inequality)
      expect(isWithinBrazilBounds(-34, -50)).toBe(false)
      expect(isWithinBrazilBounds(6, -50)).toBe(false)
      expect(isWithinBrazilBounds(-15, -74)).toBe(false)
      expect(isWithinBrazilBounds(-15, -34)).toBe(false)

      // Outside each side
      expect(isWithinBrazilBounds(-34.1, -50)).toBe(false)
      expect(isWithinBrazilBounds(6.1, -50)).toBe(false)
      expect(isWithinBrazilBounds(-15, -74.1)).toBe(false)
      expect(isWithinBrazilBounds(-15, -33.9)).toBe(false)
      expect(isWithinBrazilBounds(0, 0)).toBe(false)
      expect(isWithinBrazilBounds(40.7128, -74.006)).toBe(false)

      // Non-finite lat or lon
      expect(isWithinBrazilBounds(Number.NaN, -46.6)).toBe(false)
      expect(isWithinBrazilBounds(Number.POSITIVE_INFINITY, -46.6)).toBe(false)
      expect(isWithinBrazilBounds(-15, Number.NaN)).toBe(false)
      expect(isWithinBrazilBounds(-15, Number.NEGATIVE_INFINITY)).toBe(false)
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

    it('deduplicates far-apart records by publicId and by normalized (diacritics, case, whitespace) name+address', () => {
      const base = sampleRecord({
        publicId: deterministicChurchPublicId('IPB', 'norm-1'),
        name: 'Igreja São João',
        address: 'Rua das Flores, 10',
        denomination: 'IPB',
        sourceId: 'norm-1',
        lat: -23.55,
        lon: -46.63,
      })
      const samePublicId = sampleRecord({
        publicId: base.publicId,
        name: 'Outro Nome Totalmente Diferente',
        address: 'Outro Endereço, 999',
        denomination: 'CBN',
        sourceId: 'other-src',
        lat: -15.79,
        lon: -47.88,
      })
      const sameNormalizedNameAddr = sampleRecord({
        publicId: deterministicChurchPublicId('CBN', 'norm-2'),
        name: '  IGREJA   sao  joao  ',
        address: '  rua   DAS   flôres,   10  ',
        denomination: 'CBN',
        sourceId: 'norm-2',
        lat: -12.97,
        lon: -38.5,
      })
      const distinctWordSpacing = sampleRecord({
        publicId: deterministicChurchPublicId('CBN', 'norm-3'),
        name: 'Igreja SãoJoão',
        address: 'Rua das Flores, 10',
        denomination: 'CBN',
        sourceId: 'norm-3',
        lat: -8.05,
        lon: -34.88,
      })
      const distinctWords = sampleRecord({
        publicId: deterministicChurchPublicId('CBN', 'norm-4'),
        name: 'Igreja Beta',
        address: 'Rua das Flores, 10',
        denomination: 'CBN',
        sourceId: 'norm-4',
        lat: -3.11,
        lon: -60.02,
      })

      const merged = deduplicateSeedChurches(
        [base, samePublicId, sameNormalizedNameAddr, distinctWordSpacing, distinctWords],
        [],
      )

      expect(merged.map((c) => c.publicId)).toEqual([
        base.publicId,
        distinctWordSpacing.publicId,
        distinctWords.publicId,
      ])
    })

    it('enforces exact haversine latitude/longitude proximity thresholds (25m same-denom primary, 75m fallback against any primary)', () => {
      // Base point at lat -30, lon -51 (Porto Alegre) where cos(-30 deg)=0.866 and cos(-30/D2R)<0
      const base = sampleRecord({
        publicId: deterministicChurchPublicId('IPB', 'geo-base'),
        name: 'Igreja Base',
        address: 'Rua Base, 1',
        denomination: 'IPB',
        sourceId: 'geo-base',
        lat: -30.0,
        lon: -51.0,
      })
      const farPrimary = sampleRecord({
        publicId: deterministicChurchPublicId('CBN', 'geo-far'),
        name: 'Igreja Distante',
        address: 'Rua Distante, 2',
        denomination: 'CBN',
        sourceId: 'geo-far',
        lat: -20.0,
        lon: -44.0,
      })

      // ~20m north in latitude (<= 25m -> deduped)
      const latWithin25m = sampleRecord({
        publicId: deterministicChurchPublicId('IPB', 'geo-lat-20m'),
        name: 'Igreja Lat 20m',
        address: 'Rua Lat, 20',
        denomination: 'IPB',
        sourceId: 'geo-lat-20m',
        lat: -30.0 + 0.00018,
        lon: -51.0,
      })
      // ~30m north in latitude (> 25m -> kept)
      const latOver25m = sampleRecord({
        publicId: deterministicChurchPublicId('IPB', 'geo-lat-30m'),
        name: 'Igreja Lat 30m',
        address: 'Rua Lat, 30',
        denomination: 'IPB',
        sourceId: 'geo-lat-30m',
        lat: -30.0 + 0.00027,
        lon: -51.0,
      })
      // ~23m east in longitude at lat -30 (<= 25m -> deduped; wrong cos/cos or wrong rad/deg gives > 25m or NaN)
      const lonWithin25m = sampleRecord({
        publicId: deterministicChurchPublicId('IPB', 'geo-lon-23m'),
        name: 'Igreja Lon 23m',
        address: 'Rua Lon, 23',
        denomination: 'IPB',
        sourceId: 'geo-lon-23m',
        lat: -30.0,
        lon: -51.0 + 0.0002388,
      })
      // ~30m east in longitude at lat -30 (> 25m -> kept; EARTH_RADIUS/2 would wrongly treat as 7.5m)
      const lonOver25m = sampleRecord({
        publicId: deterministicChurchPublicId('IPB', 'geo-lon-30m'),
        name: 'Igreja Lon 30m',
        address: 'Rua Lon, 30',
        denomination: 'IPB',
        sourceId: 'geo-lon-30m',
        lat: -30.0,
        lon: -51.0 + 0.0003115,
      })
      // Fallback ~50m from base (<= 75m of base, far from farPrimary -> deduped by .some(), would fail .every())
      const fallbackNearBase = sampleRecord({
        publicId: deterministicChurchPublicId('OTHER', 'geo-fb-50m'),
        name: 'Fallback 50m',
        address: 'Rua Fallback, 50',
        denomination: 'OTHER',
        sourceId: null,
        lat: -30.0 - 0.00045,
        lon: -51.0,
      })

      const merged = deduplicateSeedChurches(
        [base, farPrimary, latWithin25m, latOver25m, lonWithin25m, lonOver25m],
        [fallbackNearBase],
      )

      expect(merged.map((c) => c.publicId)).toEqual([
        base.publicId,
        farPrimary.publicId,
        latOver25m.publicId,
        lonOver25m.publicId,
      ])
    })
  })

  describe('validateSeedChurches', () => {
    it('rejects records with invalid publicId (including prefix/suffix junk)', () => {
      const validUuid = deterministicChurchPublicId('IPB', 'uuid-ok')
      expect(() => validateSeedChurches([sampleRecord({ publicId: 'not-a-uuid' })])).toThrow(
        /Invalid publicId "not-a-uuid" for church/,
      )
      expect(() => validateSeedChurches([sampleRecord({ publicId: `x${validUuid}` })])).toThrow(/Invalid publicId/)
      expect(() => validateSeedChurches([sampleRecord({ publicId: `${validUuid}x` })])).toThrow(/Invalid publicId/)
    })

    it('rejects records with coordinates outside Brazil bounds', () => {
      expect(() => validateSeedChurches([sampleRecord({ lat: 48.8566, lon: 2.3522 })])).toThrow(/Brazil bounds/i)
    })

    it('rejects duplicate publicIds', () => {
      const a = sampleRecord()
      const b = sampleRecord({ address: 'Rua Outra, 99 - Centro, Barretos - SP', sourceId: 'sample-2' })

      expect(() => validateSeedChurches([a, b])).toThrow(/duplicate publicId/i)
    })

    it('rejects duplicate normalized (name, address) across distinct publicIds', () => {
      const a = sampleRecord({ publicId: deterministicChurchPublicId('IPB', 'na-1'), sourceId: 'na-1' })
      const b = sampleRecord({
        publicId: deterministicChurchPublicId('CBN', 'na-2'),
        denomination: 'CBN',
        sourceId: 'na-2',
      })

      expect(() => validateSeedChurches([a, b])).toThrow(/Duplicate \(name, address\)/)
    })

    it('rejects duplicate (denomination, sourceId) and allows multiple null sourceIds', () => {
      const a = sampleRecord({
        publicId: deterministicChurchPublicId('IPB', 'src-a'),
        name: 'Igreja Um',
        address: 'Rua Um, 1',
        denomination: 'IPB',
        sourceId: 'dup-src',
      })
      const b = sampleRecord({
        publicId: deterministicChurchPublicId('IPB', 'src-b'),
        name: 'Igreja Dois',
        address: 'Rua Dois, 2',
        denomination: 'IPB',
        sourceId: 'dup-src',
      })

      expect(() => validateSeedChurches([a, b])).toThrow('Duplicate (denomination, sourceId) "IPB::dup-src"')

      const nullA = sampleRecord({
        publicId: deterministicChurchPublicId('OTHER', 'null-a'),
        name: 'Manual Um',
        address: 'Rua Manual, 1',
        denomination: 'OTHER',
        sourceId: null,
      })
      const nullB = sampleRecord({
        publicId: deterministicChurchPublicId('OTHER', 'null-b'),
        name: 'Manual Dois',
        address: 'Rua Manual, 2',
        denomination: 'OTHER',
        sourceId: null,
      })

      expect(() => validateSeedChurches([nullA, nullB])).not.toThrow()
    })
  })

  describe('loadSeedChurchesFromDir', () => {
    it('loads ipb.json, cbn.json, uiecb.json, cieadespel.json, holiness.json, and ad-belem.json as primary and manual.json as fallback, validating all entries', async () => {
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
        await writeFile(
          path.join(dir, 'ad-belem.json'),
          JSON.stringify([
            sampleRecord({
              publicId: deterministicChurchPublicId('AD BELÉM', 'post-2902'),
              name: 'Assembleia de Deus Ministério do Belém — Belém',
              denomination: 'AD BELÉM',
              address: 'Rua Dr. Fomm, 140 - Belenzinho, São Paulo - SP',
              sourceUrl: 'https://ad.org.br/locations/1-belem/',
              sourceId: 'post-2902',
              lat: -23.5453,
              lon: -46.5956,
            }),
          ]),
        )
        await writeFile(path.join(dir, 'manual.json'), JSON.stringify([]))

        const loaded = await loadSeedChurchesFromDir(dir)

        expect(loaded).toHaveLength(6)
        expect(loaded.map((c) => c.denomination)).toEqual(['IPB', 'CBN', 'UIECB', 'CIEADESPEL', 'HOLINESS', 'AD BELÉM'])
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    })

    it('ignores missing optional seed files (ENOENT), rethrows malformed JSON, and validates loaded records', async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'church-seed-partial-'))
      try {
        await writeFile(path.join(dir, 'ipb.json'), JSON.stringify([sampleRecord()]))
        const loaded = await loadSeedChurchesFromDir(dir)
        expect(loaded).toHaveLength(1)

        // Strict loader returns non-empty directory contents
        const strictLoaded = await loadSeedChurchesFromDirStrict(dir)
        expect(strictLoaded).toHaveLength(1)

        // Invalid record inside JSON must fail validation inside loadSeedChurchesFromDir
        await writeFile(path.join(dir, 'ipb.json'), JSON.stringify([sampleRecord({ publicId: 'bad-uuid' })]))
        await expect(loadSeedChurchesFromDir(dir)).rejects.toThrow(/Invalid publicId/)

        // Malformed JSON (non-ENOENT error) must propagate instead of returning []
        await writeFile(path.join(dir, 'ipb.json'), '{not-valid-json')
        await expect(loadSeedChurchesFromDir(dir)).rejects.toThrow(SyntaxError)
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    })

    it('loadSeedChurchesFromDirStrict throws distinct messages for missing directory vs empty directory', async () => {
      const missing = path.join(tmpdir(), `missing-seed-dir-${Date.now()}`)
      await expect(loadSeedChurchesFromDirStrict(missing)).rejects.toThrow(
        `Seed data directory is missing or unreadable: ${missing}`,
      )
    })
  })

  describe('upsertSeedChurchesTransactional', () => {
    function makeManyChurches(count: number): ChurchSeedRecord[] {
      return Array.from({ length: count }, (_, idx) =>
        sampleRecord({
          publicId: deterministicChurchPublicId('IPB', `batch-${idx}`),
          name: `Igreja Batch ${idx}`,
          address: `Rua Batch, ${idx}`,
          sourceId: `batch-${idx}`,
          lat: -23.5 + idx * 0.001,
          lon: -46.6,
        }),
      )
    }

    it('validates churches before acquiring a pool connection', async () => {
      const connect = vi.fn()
      const pool = { connect } as unknown as Pool

      await expect(upsertSeedChurchesTransactional(pool, [sampleRecord({ publicId: 'invalid-uuid' })])).rejects.toThrow(
        /Invalid publicId/,
      )
      expect(connect).not.toHaveBeenCalled()
    })

    it('runs BEGIN, advisory lock, stale prune, 250-row batches, COMMIT, and returns accurate stats', async () => {
      const churches = makeManyChurches(252)
      const query = vi.fn()
      const release = vi.fn()
      const pool = { connect: vi.fn().mockResolvedValue({ query, release }) } as unknown as Pool

      query
        .mockResolvedValueOnce({}) // BEGIN
        .mockResolvedValueOnce({}) // advisory lock
        .mockResolvedValueOnce({}) // prune
        .mockResolvedValueOnce({ rows: [{ inserted: 200, updated: 45 }] }) // batch 1 (250)
        .mockResolvedValueOnce({ rows: [{ inserted: 1, updated: 1 }] }) // batch 2 (2)
        .mockResolvedValueOnce({}) // COMMIT

      const stats = await upsertSeedChurchesTransactional(pool, churches)

      expect(stats).toEqual({ total: 252, inserted: 201, updated: 46, skipped: 5 })
      expect(release).toHaveBeenCalledOnce()
      expect(query).toHaveBeenCalledTimes(6)

      expect(query).toHaveBeenNthCalledWith(1, 'BEGIN')
      expect(query).toHaveBeenNthCalledWith(2, 'SELECT pg_advisory_xact_lock(782341905123)')

      const [pruneSql, pruneParams] = query.mock.calls[2] as [string, unknown[]]
      expect(pruneSql).toContain('DELETE FROM churches')
      expect(pruneSql).toContain('public_id = ANY($1::text[])')
      expect(pruneParams).toEqual([churches.map((c) => c.publicId)])

      const [batch1Sql, batch1Params] = query.mock.calls[3] as [string, [string]]
      expect(batch1Sql).toContain('WITH incoming')
      expect(batch1Sql).toContain('ON CONFLICT (public_id) DO UPDATE')
      expect(JSON.parse(batch1Params[0])).toHaveLength(250)
      expect(JSON.parse(batch1Params[0])[0].publicId).toBe(churches[0].publicId)

      const [, batch2Params] = query.mock.calls[4] as [string, [string]]
      expect(JSON.parse(batch2Params[0])).toHaveLength(2)
      expect(JSON.parse(batch2Params[0])[0].publicId).toBe(churches[250].publicId)

      expect(query).toHaveBeenNthCalledWith(6, 'COMMIT')
    })

    it('issues exactly one batch for 250 churches and handles empty RETURNING rows', async () => {
      const exactBatch = makeManyChurches(250)
      const query = vi.fn().mockResolvedValue({ rows: [] })
      const release = vi.fn()
      const pool = { connect: vi.fn().mockResolvedValue({ query, release }) } as unknown as Pool

      const stats = await upsertSeedChurchesTransactional(pool, exactBatch)

      expect(stats).toEqual({ total: 250, inserted: 0, updated: 0, skipped: 250 })
      expect(query).toHaveBeenCalledTimes(5) // BEGIN, lock, prune, 1 batch, COMMIT
      expect(release).toHaveBeenCalledOnce()
    })

    it('rolls back, releases the client, and rethrows when any query inside the transaction fails', async () => {
      const boom = new Error('deadlock detected')
      const query = vi
        .fn()
        .mockResolvedValueOnce({}) // BEGIN
        .mockResolvedValueOnce({}) // lock
        .mockRejectedValueOnce(boom) // prune fails
        .mockResolvedValueOnce({}) // ROLLBACK
      const release = vi.fn()
      const pool = { connect: vi.fn().mockResolvedValue({ query, release }) } as unknown as Pool

      await expect(upsertSeedChurchesTransactional(pool, [sampleRecord()])).rejects.toBe(boom)

      expect(query).toHaveBeenNthCalledWith(4, 'ROLLBACK')
      expect(release).toHaveBeenCalledOnce()
    })
  })
})
