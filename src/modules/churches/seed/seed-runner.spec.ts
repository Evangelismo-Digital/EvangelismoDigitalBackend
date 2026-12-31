import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_DEV_ADMIN_PASSWORD, resolveSeedConfig, resolveSeedDataDir, shouldSeedAdminUser } from './seed-config'
import { loadSeedChurchesFromDirStrict } from './church-seed-loader'

describe('seed-config (standalone production seed guards)', () => {
  describe('resolveSeedConfig', () => {
    it('succeeds with ONLY DATABASE_URL in production (no SMTP, JWT, Redis, or geo env vars required)', () => {
      const cfg = resolveSeedConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@db.internal:5432/prod',
      })

      expect(cfg.databaseUrl).toBe('postgresql://user:pass@db.internal:5432/prod')
      expect(cfg.nodeEnv).toBe('production')
      expect(cfg.seedAdmin.enabled).toBe(false)
    })

    it('prefers DATABASE_URL_LOCAL when set (matching prisma.config.ts), falling back to DATABASE_URL', () => {
      const cfg = resolveSeedConfig({
        DATABASE_URL_LOCAL: 'postgresql://local/db',
        DATABASE_URL: 'postgresql://remote/db',
      })
      expect(cfg.databaseUrl).toBe('postgresql://local/db')
    })

    it('fails fast when neither DATABASE_URL nor DATABASE_URL_LOCAL is provided', () => {
      expect(() => resolveSeedConfig({ NODE_ENV: 'production' })).toThrow(/DATABASE_URL/i)
    })
  })

  describe('shouldSeedAdminUser / production admin security guard', () => {
    it('auto-enables dev admin in non-production environments', () => {
      const result = shouldSeedAdminUser({ NODE_ENV: 'development' })
      expect(result.enabled).toBe(true)
      expect(result.password).toBe(DEFAULT_DEV_ADMIN_PASSWORD)
    })

    it('skips admin seeding in NODE_ENV=production by default', () => {
      const result = shouldSeedAdminUser({ NODE_ENV: 'production' })
      expect(result.enabled).toBe(false)
    })

    it('rejects SEED_ADMIN_ENABLED=true in production when password is missing or uses the hardcoded default', () => {
      expect(() =>
        shouldSeedAdminUser({
          NODE_ENV: 'production',
          SEED_ADMIN_ENABLED: 'true',
        }),
      ).toThrow(/SEED_ADMIN_PASSWORD/i)

      expect(() =>
        shouldSeedAdminUser({
          NODE_ENV: 'production',
          SEED_ADMIN_ENABLED: 'true',
          SEED_ADMIN_PASSWORD: DEFAULT_DEV_ADMIN_PASSWORD,
        }),
      ).toThrow(/default/i)
    })

    it('allows admin seeding in production ONLY when SEED_ADMIN_ENABLED=true and a strong non-default password is set', () => {
      const result = shouldSeedAdminUser({
        NODE_ENV: 'production',
        SEED_ADMIN_ENABLED: 'true',
        SEED_ADMIN_PASSWORD: 'Prod-Strong-Unique-Password-2026!',
      })
      expect(result.enabled).toBe(true)
      expect(result.password).toBe('Prod-Strong-Unique-Password-2026!')
    })
  })

  describe('resolveSeedDataDir', () => {
    it('resolves prisma/seed-data independent of process.cwd() using explicit override or module baseDir', () => {
      const fromDist = resolveSeedDataDir({ baseDir: '/app/dist' })
      expect(fromDist).toBe('/app/prisma/seed-data')

      const explicit = resolveSeedDataDir({ baseDir: '/app/dist', envDir: '/custom/seed-data' })
      expect(explicit).toBe('/custom/seed-data')
    })
  })

  describe('loadSeedChurchesFromDirStrict (fail-fast guard)', () => {
    it('throws when the seed directory is missing or contains zero churches', async () => {
      const missing = path.join(tmpdir(), `nonexistent-seed-${Date.now()}`)
      await expect(loadSeedChurchesFromDirStrict(missing)).rejects.toThrow(/missing|empty|no church/i)

      const emptyDir = await mkdtemp(path.join(tmpdir(), 'empty-seed-dir-'))
      try {
        await writeFile(path.join(emptyDir, 'ipb.json'), '[]')
        await writeFile(path.join(emptyDir, 'cbn.json'), '[]')
        await writeFile(path.join(emptyDir, 'manual.json'), '[]')
        await expect(loadSeedChurchesFromDirStrict(emptyDir)).rejects.toThrow(/empty|no church/i)
      } finally {
        await rm(emptyDir, { recursive: true, force: true })
      }
    })
  })
})
