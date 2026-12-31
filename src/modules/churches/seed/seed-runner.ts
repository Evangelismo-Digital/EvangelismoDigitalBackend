import { hash } from 'bcryptjs'
import { Pool } from 'pg'
import { loadSeedChurchesFromDirStrict, SeedUpsertStats, upsertSeedChurchesTransactional } from './church-seed-loader'
import { resolveSeedConfig, resolveSeedDataDir, SeedAdminDecision } from './seed-config'

const ADMIN_PUBLIC_ID = '0197f9cb-e9dd-72f2-8bea-863124fbec4c'
const ADMIN_EMAIL = 'admin@example.com'
const ADMIN_USERNAME = 'Admin'
const ADMIN_CPF = '111.111.111-11'
const SEED_POOL_MAX = 4

const UPSERT_ADMIN_SQL = `
  INSERT INTO users (
    public_id, name, username, email, cpf, password_hash, role, created_at, updated_at
  )
  VALUES ($1, $2, $3, $4, $5, $6, 'ADMIN', NOW(), NOW())
  ON CONFLICT DO NOTHING
`

export interface SeedRunSummary {
  nodeEnv: string
  seedDataDir: string
  adminSeeded: boolean
  churches: SeedUpsertStats
  durationMs: number
}

export interface RunSeedOptions {
  env?: Record<string, string | undefined>
  baseDir?: string
}

async function seedAdminIfEnabled(pool: Pool, decision: SeedAdminDecision): Promise<boolean> {
  if (!decision.enabled || !decision.password) {
    return false
  }

  const passwordHash = await hash(decision.password, decision.hashSaltRounds)
  const result = await pool.query(UPSERT_ADMIN_SQL, [
    ADMIN_PUBLIC_ID,
    'Admin User',
    ADMIN_USERNAME,
    ADMIN_EMAIL,
    ADMIN_CPF,
    passwordHash,
  ])

  return (result.rowCount ?? 0) > 0
}

export async function runDatabaseSeed(options: RunSeedOptions = {}): Promise<SeedRunSummary> {
  const startedAt = Date.now()
  const env = options.env ?? process.env
  const config = resolveSeedConfig(env)
  const seedDataDir = resolveSeedDataDir({
    baseDir: options.baseDir ?? process.cwd(),
    envDir: env.CHURCH_SEED_DATA_DIR,
  })

  const churches = await loadSeedChurchesFromDirStrict(seedDataDir)
  const pool = new Pool({ connectionString: config.databaseUrl, max: SEED_POOL_MAX })

  try {
    const adminSeeded = await seedAdminIfEnabled(pool, config.seedAdmin)
    const churchStats = await upsertSeedChurchesTransactional(pool, churches)

    return {
      nodeEnv: config.nodeEnv,
      seedDataDir,
      adminSeeded,
      churches: churchStats,
      durationMs: Date.now() - startedAt,
    }
  } finally {
    await pool.end()
  }
}
