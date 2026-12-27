import { afterAll, describe, expect, it } from 'vitest'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { prisma } from '@infra/database/prisma'
import { asyncLocalStorage } from '@infra/logger/async-local-storage'
import { PrismaMarketingConsentRepository } from '@modules/marketing/repositories/prisma-marketing-consent.repository'
import { PrismaUsersRepository } from '@modules/users/repositories/prisma-users.repository'
import { PrismaAuthenticationAuditRepository } from './prisma-authentication-audit.repository'

/**
 * The lookups that run on every login, every authenticated request, every nightly
 * cleanup and every monitoring read must not get slower as the tables grow.
 *
 * Each one runs through its repository on a large table, inside a transaction that
 * is rolled back; Postgres itself then says how many rows it had to walk through
 * without an index.
 */
const ROWS = 20_000
const db = new DatabaseContext()
const users = new PrismaUsersRepository(new PrismaErrorMapper({}), db)
const audits = new PrismaAuthenticationAuditRepository(db)
const consents = new PrismaMarketingConsentRepository(db)

class RollBack extends Error {}

async function rowsWalkedWithoutIndex(table: string, fill: () => Promise<unknown>, lookup: () => Promise<unknown>) {
  let walked = -1
  const counter = async () => {
    const [row] = await db.client.$queryRaw<{ rows: number }[]>`
      SELECT seq_tup_read::int AS rows FROM pg_stat_xact_user_tables WHERE relname = ${table}`
    return row.rows
  }

  const run = asyncLocalStorage.run(
    { requestId: 'index-check', requestInfo: { host: 'test', protocol: 'http', userAgent: 'test' } },
    () =>
      db.runInTransaction(
        async () => {
          await fill()
          await db.client.$executeRawUnsafe(`ANALYZE ${table}`)
          const before = await counter()
          await lookup()
          walked = (await counter()) - before
          throw new RollBack()
        },
        { timeout: 30_000 },
      ),
  )
  await expect(run).rejects.toBeInstanceOf(RollBack)
  return walked
}

const manyUsers = () => db.client.$executeRaw`
  INSERT INTO users (public_id, name, username, email, cpf, password_hash, token, updated_at)
  SELECT 'p' || g, 'n', 'user' || g, 'user' || g || '@example.com', 'cpf' || g, 'x', 'token' || g, now()
    FROM generate_series(1, ${ROWS}::int) g`

const manyAudits = () => db.client.$executeRaw`
  INSERT INTO authentication_audit (id, status, created_at)
  SELECT 'a' || g, 'SUCCESS', now() - g * interval '1 minute' FROM generate_series(1, ${ROWS}::int) g`

const manySignups = () => db.client.$executeRaw`
  WITH form AS (
    INSERT INTO form_submissions (public_id, name, "lastName", email, "decisaoPorCristo", "updatedAt")
    VALUES ('index-check', 'n', 'n', 'index-check@example.com', false, now()) RETURNING id)
  INSERT INTO marketing_consents (public_id, form_submission_id, email, list_id, source, consent_text_version, status, updated_at)
  SELECT 'c' || g, form.id, 'user' || g || '@example.com', 'l', 's', 'v',
         (CASE WHEN g % 100 = 0 THEN 'PENDING' ELSE 'SUCCEEDED' END)::"MarketingConsentStatus", now()
    FROM form, generate_series(1, ${ROWS}::int) g`

afterAll(() => prisma.$disconnect())

describe('lookups that must stay fast on large tables', () => {
  it.each([
    ['signing in with an e-mail', () => users.findBy({ email: 'user5000@example.com' })],
    ['signing in with a username', () => users.findBy({ username: 'user5000' })],
    ['checking a session', () => users.findBy({ publicId: 'p5000' })],
    ['opening a password-reset link', () => users.findByToken({ token: 'token5000' })],
  ])('%s goes through an index', async (_title, lookup) => {
    expect(await rowsWalkedWithoutIndex('users', manyUsers, lookup)).toBe(0)
  })

  it('erasing old login records goes through an index', async () => {
    const aWeekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
    // A small batch: deleting many ids from a table this size, Postgres rightly prefers to walk it.
    const batch = 10

    expect(
      await rowsWalkedWithoutIndex('authentication_audit', manyAudits, () => audits.deleteOlderThan(aWeekAgo, batch)),
    ).toBe(0)
  })

  it('the monitoring read of waiting signups goes through an index', async () => {
    expect(await rowsWalkedWithoutIndex('marketing_consents', manySignups, () => consents.oldestDueMs())).toBe(0)
  })

  // Counterweight: the counter does notice a walk through the whole table.
  it('listing every user is seen as walking through all of them', async () => {
    expect(await rowsWalkedWithoutIndex('users', manyUsers, () => users.list())).toBeGreaterThanOrEqual(ROWS)
  })
})
