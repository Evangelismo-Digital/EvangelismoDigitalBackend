/**
 * Integration — the migration to one row per e-mail, applied to a table as it was before it,
 * in a schema of its own on the test database.
 */
import { readFile } from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '@infra/database/prisma'

const SCHEMA = 'before_one_row_per_email'
const MIGRATION = 'prisma/migrations/20261231200000_outbox_one_row_per_email/migration.sql'

const inSchema = (sql: string) => `SET LOCAL search_path TO ${SCHEMA}; ${sql}`
const columns = () =>
  prisma.$queryRaw<{ name: string }[]>`
    SELECT column_name AS name FROM information_schema.columns
    WHERE table_schema = ${SCHEMA} AND table_name = 'outbox_events' ORDER BY column_name`

/** One statement for the database, so it runs in one transaction, as Prisma applies it. */
const run = (sql: string) => prisma.$executeRawUnsafe(`DO $run$ BEGIN ${sql} END $run$`)

async function applyMigration(): Promise<void> {
  const statements = (await readFile(MIGRATION, 'utf8')).replaceAll(/^--.*$/gm, '')
  // Its own DO block becomes a nested one.
  const nested = statements.replace('DO $$\nDECLARE', 'DECLARE').replace('END $$;', 'END;')
  await run(inSchema(nested))
}

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
  await prisma.$executeRawUnsafe(`CREATE SCHEMA ${SCHEMA}`)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE ${SCHEMA}.outbox_events (
      type TEXT NOT NULL,
      pending_recipients TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
      permanent_recipient_keys TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[])`)
})

afterAll(async () => {
  await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
  await prisma.$disconnect()
})

const add = (type: string, extra = 'DEFAULT, DEFAULT') =>
  prisma.$executeRawUnsafe(`INSERT INTO ${SCHEMA}.outbox_events VALUES ('${type}', ${extra})`)

describe('the migration to one row per e-mail', () => {
  it('drops the recipient columns and keeps the events of a single e-mail', async () => {
    await add('PasswordResetRequested')
    await add('ChurchSearchLeadCreated')

    await applyMigration()

    expect(await columns()).toEqual([{ name: 'type' }])
    expect(await prisma.$queryRawUnsafe(`SELECT count(*)::int AS left FROM ${SCHEMA}.outbox_events`)).toEqual([
      { left: 2 },
    ])
  })

  it.each([
    ['an old form event', 'FormSubmissionCreated', undefined],
    ['a half-sent event', 'ChurchSearchLeadCreated', "ARRAY['staff'], DEFAULT"],
    ['a partly refused event', 'ChurchSearchLeadCreated', "DEFAULT, ARRAY['user']"],
  ])('stops at %s, says what to do, and erases nothing', async (_what, type, extra) => {
    await add(type, extra)

    await expect(applyMigration()).rejects.toThrow(/ainda tem 1 evento\(s\) no formato antigo.*outbox:triage/s)

    expect(await columns()).toHaveLength(3)
    expect(await prisma.$queryRawUnsafe(`SELECT count(*)::int AS left FROM ${SCHEMA}.outbox_events`)).toEqual([
      { left: 1 },
    ])
  })
})
