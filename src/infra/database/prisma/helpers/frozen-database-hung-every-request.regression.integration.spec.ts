/**
 * Regression — API-DB-01: a database that stopped answering hung every request.
 *
 * What broke: the pool had a time limit to connect, but none for an answer. When
 * Postgres froze with connections already open, each query waited forever and kept
 * its connection, so a few requests were enough to occupy the whole pool.
 *
 * Why it mattered: the API kept accepting visitors and never answered them, and
 * did not recover until it was restarted.
 *
 * Counterweight: a slow answer that still arrives in time is not cut off.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import { env } from '@config/env/index'
import { startCuttableProxy } from '../../../../testing/cuttable-proxy'

const ANSWER_LIMIT_MS = 1_000

let proxy: Awaited<ReturnType<typeof startCuttableProxy>>
let prisma: PrismaClient

beforeAll(async () => {
  const url = new URL(env.DATABASE_URL)
  proxy = await startCuttableProxy({ host: url.hostname, port: Number(url.port || 5432) })
  url.host = `127.0.0.1:${proxy.port}`
  Object.assign(env, { DATABASE_URL: url.href, DATABASE_URL_LOCAL: url.href, DB_QUERY_TIMEOUT: ANSWER_LIMIT_MS })
  // The pool reads its settings when the module loads.
  vi.resetModules()
  vi.doMock('@config/env/index', () => ({ env }))
  prisma = (await import('../index.js')).prisma
})

// No `$disconnect()`: it stops listening for the errors of the connections cut here.
afterAll(() => {
  proxy.stop()
})

it('gives up on a frozen database at the time limit, and works again once it is back', async () => {
  await prisma.$queryRaw`SELECT 1`
  proxy.freeze()

  const outcome = await Promise.race([
    prisma.$queryRaw`SELECT 1`.then(
      () => 'answered',
      () => 'gave up',
    ),
    new Promise((resolve) => setTimeout(resolve, ANSWER_LIMIT_MS * 3, 'hung')),
  ])
  proxy.restore()

  expect(outcome).toBe('gave up')
  await vi.waitFor(async () => {
    expect(await prisma.$queryRaw`SELECT 1 AS one`).toEqual([{ one: 1 }])
  })
})

it('waits for a slow answer that arrives within the limit', async () => {
  await expect(prisma.$executeRaw`SELECT pg_sleep(0.4)`).resolves.toBe(1)
})
