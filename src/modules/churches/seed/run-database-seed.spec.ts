import { describe, it, expect, vi, beforeEach } from 'vitest'

const { mockQuery, mockEnd, mockLoadChurches, mockUpsertChurches } = vi.hoisted(() => ({
  mockQuery: vi.fn(),
  mockEnd: vi.fn(),
  mockLoadChurches: vi.fn(),
  mockUpsertChurches: vi.fn(),
}))

vi.mock('pg', () => ({
  Pool: class {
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
    mockUpsertChurches.mockResolvedValue({ total: 1, inserted: 1, updated: 0 })
    mockEnd.mockResolvedValue(undefined)
  })

  it('seeds admin in development and upserts churches transactionally, always closing the pool', async () => {
    mockQuery.mockResolvedValueOnce({ rowCount: 1 })

    const summary = await runDatabaseSeed({
      env: {
        NODE_ENV: 'development',
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
        CHURCH_SEED_DATA_DIR: '/tmp/seed',
      },
      baseDir: '/tmp',
    })

    expect(summary.adminSeeded).toBe(true)
    expect(summary.churches).toEqual({ total: 1, inserted: 1, updated: 0 })
    expect(mockQuery).toHaveBeenCalledOnce()
    expect(mockEnd).toHaveBeenCalledOnce()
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
    expect(mockQuery).not.toHaveBeenCalled()
    expect(mockEnd).toHaveBeenCalledOnce()
  })
})
