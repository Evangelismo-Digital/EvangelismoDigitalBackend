/**
 * Regression — `npm run outbox:triage` printed its answer and never ended.
 *
 * What broke: the database pool belongs to the application, which keeps DB_POOL_MIN
 * connections open for good. The command waited forever on that idle connection, so
 * an operator was left with a stuck terminal and a script calling it would hang. The
 * unit specs call the functions, not the process, and could not see it.
 *
 * Defect: OUTBOX-TRIAGE-01 (caught by running the command, 2026-12-26).
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '@infra/database/prisma'

const GIVE_UP_MS = 15_000

function runCommand(env: NodeJS.ProcessEnv, ...args: string[]) {
  return new Promise<{ code: unknown; killed: boolean; output: string }>((resolve) => {
    execFile(
      process.execPath,
      ['--import', 'tsx', 'scripts/outbox-triage.ts', ...args],
      { timeout: GIVE_UP_MS, env: { ...process.env, DB_POOL_MIN: '1', ...env } },
      (error, stdout, stderr) => {
        resolve({ code: error?.code ?? 0, killed: error?.killed ?? false, output: stdout + stderr })
      },
    )
  })
}

beforeEach(async () => {
  await prisma.outboxEvent.deleteMany()
})

afterAll(async () => {
  await prisma.outboxEvent.deleteMany()
  await prisma.$disconnect()
})

describe('the outbox:triage command, as a process', { timeout: GIVE_UP_MS + 5_000 }, () => {
  it('ends by itself, with exit code 0, after listing the failed events', async () => {
    const publicId = randomUUID()
    await prisma.outboxEvent.create({
      data: { publicId, type: 'FormVisitorEmailRequested', status: 'FAILED', payload: {} },
    })

    const { code, killed, output } = await runCommand({}, 'list')

    expect(output).toContain('Eventos FAILED encontrados (1)')
    expect(output).toContain(publicId)
    expect(killed).toBe(false)
    expect(code).toBe(0)
  })

  // Counterweight: ending early must not turn every run into a success.
  it('ends with exit code 1 when the database cannot be reached', async () => {
    const nowhere = 'postgresql://nobody:nothing@127.0.0.1:1/none_test'

    const { code, killed, output } = await runCommand({ DATABASE_URL: nowhere, DATABASE_URL_LOCAL: nowhere }, 'list')

    expect(output).toContain('Falha ao listar eventos FAILED')
    expect(killed).toBe(false)
    expect(code).toBe(1)
  })
})
