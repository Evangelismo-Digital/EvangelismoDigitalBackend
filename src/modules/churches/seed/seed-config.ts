import { timingSafeEqual } from 'node:crypto'
import path from 'node:path'

export const DEFAULT_DEV_ADMIN_PASSWORD = ['ChangeMe123!', 'SeedAdmin'].join('')
const DEFAULT_HASH_SALT_ROUNDS = 12
const MIN_PROD_ADMIN_PASSWORD_LENGTH = 12

export interface SeedAdminDecision {
  enabled: boolean
  password?: string
  hashSaltRounds: number
}

export interface SeedConfig {
  databaseUrl: string
  nodeEnv: string
  seedAdmin: SeedAdminDecision
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : undefined
}

function parseSaltRounds(raw: string | undefined): number {
  const parsed = Number(raw)
  return Number.isInteger(parsed) && parsed >= 4 && parsed <= 15 ? parsed : DEFAULT_HASH_SALT_ROUNDS
}

function equalsConstantTime(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

function assertProductionPassword(password: string | undefined): string {
  if (!password) {
    throw new Error('SEED_ADMIN_PASSWORD is required when SEED_ADMIN_ENABLED=true in production')
  }
  if (equalsConstantTime(password, DEFAULT_DEV_ADMIN_PASSWORD)) {
    throw new Error('SEED_ADMIN_PASSWORD must not use the hardcoded default password in production')
  }
  if (password.length < MIN_PROD_ADMIN_PASSWORD_LENGTH) {
    throw new Error(`SEED_ADMIN_PASSWORD must be at least ${MIN_PROD_ADMIN_PASSWORD_LENGTH} characters in production`)
  }
  return password
}

export function shouldSeedAdminUser(env: Record<string, string | undefined>): SeedAdminDecision {
  const nodeEnv = nonEmpty(env.NODE_ENV) ?? 'development'
  const hashSaltRounds = parseSaltRounds(env.HASH_SALT_ROUNDS)

  if (nodeEnv !== 'production') {
    return {
      enabled: true,
      password: nonEmpty(env.SEED_ADMIN_PASSWORD) ?? DEFAULT_DEV_ADMIN_PASSWORD,
      hashSaltRounds,
    }
  }

  if (nonEmpty(env.SEED_ADMIN_ENABLED) !== 'true') {
    return { enabled: false, hashSaltRounds }
  }

  return {
    enabled: true,
    password: assertProductionPassword(nonEmpty(env.SEED_ADMIN_PASSWORD)),
    hashSaltRounds,
  }
}

export function resolveSeedConfig(env: Record<string, string | undefined>): SeedConfig {
  const databaseUrl = nonEmpty(env.DATABASE_URL_LOCAL) ?? nonEmpty(env.DATABASE_URL)
  if (!databaseUrl) {
    throw new Error('Missing DATABASE_URL (or DATABASE_URL_LOCAL) for database seeding')
  }

  return {
    databaseUrl,
    nodeEnv: nonEmpty(env.NODE_ENV) ?? 'development',
    seedAdmin: shouldSeedAdminUser(env),
  }
}

export function resolveSeedDataDir(options: { baseDir: string; envDir?: string }): string {
  const override = nonEmpty(options.envDir)
  if (override) {
    return path.resolve(override)
  }

  const baseName = path.basename(options.baseDir)
  if (baseName === 'dist' || baseName === 'prisma') {
    return path.resolve(options.baseDir, '..', 'prisma', 'seed-data')
  }

  return path.resolve(options.baseDir, 'prisma', 'seed-data')
}
