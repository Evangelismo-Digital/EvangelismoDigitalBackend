import { execFileSync } from 'node:child_process'
import { Client } from 'pg'
import type { TestProject } from 'vitest/node'
import { requireTestDatabase } from './require-test-database.ts'

/**
 * Creates and migrates the suites' own database, so a test run never touches the
 * development one. Runs once per `vitest` process, whatever the number of projects.
 */
const shared = globalThis as typeof globalThis & { testDatabaseReady?: Promise<void> }

async function createIfMissing(url: URL, name: string): Promise<void> {
  const server = new URL(url)
  server.pathname = '/postgres'
  server.search = ''
  const client = new Client({ connectionString: server.toString() })
  await client.connect()
  try {
    const found = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])
    if (found.rowCount === 0) await client.query(`CREATE DATABASE ${client.escapeIdentifier(name)}`)
  } finally {
    await client.end()
  }
}

async function prepare(databaseUrl: string | undefined): Promise<void> {
  const { url, name } = requireTestDatabase(databaseUrl)
  await createIfMissing(url, name)
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, DATABASE_URL: url.toString(), DATABASE_URL_LOCAL: url.toString() },
  })
}

export default async function setup(project: TestProject): Promise<void> {
  const { env } = project.config
  shared.testDatabaseReady ??= prepare(env.DATABASE_URL_LOCAL || env.DATABASE_URL)
  await shared.testDatabaseReady
}
