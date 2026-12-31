import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '@infra/database/prisma'
import {
  ChurchSeedRecord,
  deterministicChurchPublicId,
  upsertSeedChurchesTransactional,
} from '@modules/churches/seed/church-seed-loader'

function makeChurch(overrides: Partial<ChurchSeedRecord> = {}): ChurchSeedRecord {
  return {
    publicId: deterministicChurchPublicId('IPB', 'seed-int-1'),
    name: '1ª Igreja Presbiteriana de Barretos',
    denomination: 'IPB',
    address: 'Rua 22, 631 - Centro, Barretos - SP',
    phone: '1733222729',
    email: 'primeiraipbbarretos@gmail.com',
    website: 'https://ipbarretos.com.br',
    sourceUrl: 'https://www.icalvinus.app/consulta_ipb/anuario_igrejas.html',
    sourceId: 'seed-int-1',
    lat: -20.5580218,
    lon: -48.5703365,
    ...overrides,
  }
}

let pool: Pool

beforeAll(async () => {
  await prisma.$connect()
  const connectionString = process.env.DATABASE_URL_LOCAL || process.env.DATABASE_URL
  pool = new Pool({ connectionString })
})

beforeEach(async () => {
  await prisma.church.deleteMany()
})

afterAll(async () => {
  await prisma.church.deleteMany()
  await pool.end()
  await prisma.$disconnect()
})

describe('upsertSeedChurchesTransactional (production-grade Postgres + PostGIS integration)', () => {
  it('upserts idempotently with exact inserted/updated/skipped counts while preserving unrelated admin rows', async () => {
    await prisma.church.create({
      data: {
        name: 'Igreja Manual Existente',
        denomination: 'OTHER',
        address: 'Rua Manual, 10 - Centro, Niterói - RJ',
        lat: -22.9,
        lon: -43.1,
      },
    })

    const initial = [
      makeChurch(),
      makeChurch({
        publicId: deterministicChurchPublicId('CBN', '2270'),
        name: 'Igreja Batista Nacional Nova Aliança',
        denomination: 'CBN',
        address: 'Rua José de Araújo, 183 - Chico Mendes, Rio Branco - AC',
        phone: '6832233623',
        email: 'prgiocondo.ac@gmail.com',
        website: null,
        sourceUrl: 'https://www.membrosweb.com.br/SBN/form.jsp?sys=SBN&formID=464570337',
        sourceId: '2270',
        lat: -9.974,
        lon: -67.81,
      }),
    ]

    const first = await upsertSeedChurchesTransactional(pool, initial)
    expect(first).toEqual({ total: 2, inserted: 2, updated: 0, skipped: 0 })

    // Re-run with updated phone on the IPB church
    const updated = [{ ...initial[0], phone: '17999990000' }, initial[1]]
    const second = await upsertSeedChurchesTransactional(pool, updated)
    expect(second).toEqual({ total: 2, inserted: 0, updated: 2, skipped: 0 })

    const rows = await prisma.church.findMany({ orderBy: { id: 'asc' } })
    expect(rows).toHaveLength(3)
    expect(rows.find((c) => c.name === 'Igreja Manual Existente')).toBeDefined()
    expect(rows.find((c) => c.sourceId === 'seed-int-1')?.phone).toBe('17999990000')
  })

  it('preserves a pre-existing admin church on (name, address) collision instead of throwing 23505', async () => {
    const adminRow = await prisma.church.create({
      data: {
        name: '1ª Igreja Presbiteriana de Barretos',
        denomination: 'OTHER',
        address: 'Rua 22, 631 - Centro, Barretos - SP',
        phone: '17988887777',
        lat: -20.558,
        lon: -48.57,
      },
    })

    const seedBatch = [
      makeChurch(),
      makeChurch({
        publicId: deterministicChurchPublicId('CBN', '2270'),
        name: 'Igreja Batista Nacional Nova Aliança',
        denomination: 'CBN',
        address: 'Rua José de Araújo, 183 - Chico Mendes, Rio Branco - AC',
        sourceId: '2270',
        lat: -9.974,
        lon: -67.81,
      }),
    ]

    const stats = await upsertSeedChurchesTransactional(pool, seedBatch)
    expect(stats).toEqual({ total: 2, inserted: 1, updated: 0, skipped: 1 })

    const kept = await prisma.church.findUnique({ where: { publicId: adminRow.publicId } })
    expect(kept?.phone).toBe('17988887777')
    expect(kept?.denomination).toBe('OTHER')
    expect(await prisma.church.count()).toBe(2)
  })

  it('serializes concurrent seed runs cleanly via pg_advisory_xact_lock with zero deadlocks or 23505 errors', async () => {
    const batch = Array.from({ length: 20 }, (_, i) =>
      makeChurch({
        publicId: deterministicChurchPublicId('IPB', `concurrent-${i}`),
        name: `Igreja Concorrente ${i}`,
        address: `Rua Concorrente, ${i + 1} - Centro, Barretos - SP`,
        sourceId: `concurrent-${i}`,
      }),
    )

    const [a, b] = await Promise.all([
      upsertSeedChurchesTransactional(pool, batch),
      upsertSeedChurchesTransactional(pool, batch),
    ])

    expect(a.inserted + b.inserted).toBe(20)
    expect(a.updated + b.updated).toBe(20)
    expect(await prisma.church.count()).toBe(20)
  })

  it('prunes stale catalog rows (source_id IS NOT NULL) removed from newer seed data while preserving admin rows (source_id IS NULL)', async () => {
    await prisma.church.create({
      data: {
        name: 'Igreja Criada pelo Admin',
        denomination: 'OTHER',
        address: 'Rua Admin, 1 - Centro, Niterói - RJ',
        lat: -22.9,
        lon: -43.1,
      },
    })

    const initial = [
      makeChurch({ publicId: deterministicChurchPublicId('IPB', 'keep-1'), sourceId: 'keep-1' }),
      makeChurch({
        publicId: deterministicChurchPublicId('IPB', 'stale-dup'),
        name: 'Igreja Duplicada Removida',
        address: 'Rua Velha, 2 - Centro, Barretos - SP',
        sourceId: 'stale-dup',
      }),
    ]
    await upsertSeedChurchesTransactional(pool, initial)
    expect(await prisma.church.count()).toBe(3)

    // Newer seed removes 'stale-dup'
    await upsertSeedChurchesTransactional(pool, [initial[0]])

    const remaining = await prisma.church.findMany({ orderBy: { name: 'asc' } })
    expect(remaining.map((c) => c.name)).toEqual(['1ª Igreja Presbiteriana de Barretos', 'Igreja Criada pelo Admin'])
  })

  it('rejects out-of-Brazil coordinates before inserting any row', async () => {
    const invalid = [makeChurch({ lat: 48.8566, lon: 2.3522 })]

    await expect(upsertSeedChurchesTransactional(pool, invalid)).rejects.toThrow(/Brazil bounds/i)
    expect(await prisma.church.count()).toBe(0)
  })
})
