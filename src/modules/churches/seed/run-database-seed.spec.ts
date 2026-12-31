import { describe, it, expect, vi, beforeEach } from 'vitest'

const { mockPoolCtor, mockQuery, mockEnd, mockLoadChurches, mockUpsertChurches } = vi.hoisted(() => ({
  mockPoolCtor: vi.fn(),
  mockQuery: vi.fn(),
  mockEnd: vi.fn(),
  mockLoadChurches: vi.fn(),
  mockUpsertChurches: vi.fn(),
}))

vi.mock('pg', () => ({
  Pool: class {
    constructor(config: unknown) {
      mockPoolCtor(config)
    }
    query = mockQuery
    end = mockEnd
  },
}))

vi.mock('./church-seed-loader', () => ({
  loadSeedChurchesFromDirStrict: mockLoadChurches,
  upsertSeedChurchesTransactional: mockUpsertChurches,
}))

import { runDatabaseSeed } from './seed-runner'

describe('runDatabaseSeed (seed-runner)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockLoadChurches.mockResolvedValue([{ name: 'Igreja 1' }])
    mockUpsertChurches.mockResolvedValue({ total: 1, inserted: 1, updated: 0, skipped: 0 })
    mockEnd.mockResolvedValue(undefined)
  })

  it('seeds admin in development with exact SQL/params, pool config, durationMs, and closes the pool', async () => {
    mockQuery.mockResolvedValueOnce({ rowCount: 1 })

    const summary = await runDatabaseSeed({
      env: {
        NODE_ENV: 'development',
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
        CHURCH_SEED_DATA_DIR: '/tmp/seed',
        HASH_SALT_ROUNDS: '4',
      },
      baseDir: '/tmp',
    })

    expect(summary.adminSeeded).toBe(true)
    expect(summary.nodeEnv).toBe('development')
    expect(summary.seedDataDir).toBe('/tmp/seed')
    expect(summary.churches).toEqual({ total: 1, inserted: 1, updated: 0, skipped: 0 })
    expect(summary.durationMs).toBeGreaterThanOrEqual(0)
    expect(summary.durationMs).toBeLessThan(60_000)

    expect(mockPoolCtor).toHaveBeenCalledExactlyOnceWith({
      connectionString: 'postgresql://user:pass@localhost:5432/db',
      max: 4,
    })

    expect(mockQuery).toHaveBeenCalledOnce()
    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]]
    expect(sql).toContain('INSERT INTO users')
    expect(sql).toContain('ON CONFLICT DO NOTHING')
    expect(params).toEqual([
      '0197f9cb-e9dd-72f2-8bea-863124fbec4c',
      'Admin User',
      'Admin',
      'admin@example.com',
      '111.111.111-11',
      expect.stringMatching(/^\$2[aby]\$/),
    ])
    expect(mockEnd).toHaveBeenCalledOnce()
  })

  it('reports adminSeeded=false when admin insert affects 0 rows (already exists) or rowCount is null', async () => {
    mockQuery.mockResolvedValueOnce({ rowCount: 0 })

    const existing = await runDatabaseSeed({
      env: {
        NODE_ENV: 'development',
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
        HASH_SALT_ROUNDS: '4',
      },
      baseDir: '/custom-base',
    })

    expect(existing.adminSeeded).toBe(false)
    expect(existing.seedDataDir).toBe('/custom-base/prisma/seed-data')

    mockQuery.mockResolvedValueOnce({ rowCount: null })
    const nullCount = await runDatabaseSeed({
      env: {
        NODE_ENV: 'development',
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
        HASH_SALT_ROUNDS: '4',
      },
      baseDir: '/custom-base',
    })
    expect(nullCount.adminSeeded).toBe(false)
  })

  it('skips admin seeding in production and still upserts churches and closes pool', async () => {
    const summary = await runDatabaseSeed({
      env: {
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/prod',
      },
      baseDir: '/tmp',
    })

    expect(summary.adminSeeded).toBe(false)
    expect(summary.seedDataDir).toBe('/tmp/prisma/seed-data')
    expect(summary.durationMs).toBeGreaterThanOrEqual(0)
    expect(summary.durationMs).toBeLessThan(60_000)
    expect(mockQuery).not.toHaveBeenCalled()
    expect(mockEnd).toHaveBeenCalledOnce()
  })
})
