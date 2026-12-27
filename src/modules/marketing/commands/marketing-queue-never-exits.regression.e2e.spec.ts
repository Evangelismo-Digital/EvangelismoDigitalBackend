/**
 * Regression — `npm run marketing:queue -- list` printed its answer and never ended.
 *
 * What broke: the database pool belongs to the application, which keeps DB_POOL_MIN
 * connections open for good, and `prisma.$disconnect()` does not close a pool it was
 * handed. The command waited forever on that idle connection. In production it runs
 * through `docker exec`, so an operator would be left with a stuck terminal, and a
 * script calling it would hang. The unit specs call the function, not the process,
 * and could not see it.
 *
 * Defect: CTCT-SIGNUP-9 (caught by running the command, 2026-12-26).
 */
import { execFile } from 'node:child_process'
import { describe, expect, it } from 'vitest'

const GIVE_UP_MS = 20_000

function runCommand(...args: string[]): Promise<{ code: unknown; killed: boolean; stdout: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--import', 'tsx', 'src/marketing-queue.ts', ...args],
      { timeout: GIVE_UP_MS, env: { ...process.env, DB_POOL_MIN: '1' } },
      (error, stdout) => {
        resolve({ code: error?.code ?? 0, killed: error?.killed ?? false, stdout })
      },
    )
  })
}

describe('the marketing:queue command, as a process', { timeout: GIVE_UP_MS + 5_000 }, () => {
  it('ends by itself, with exit code 0, after everything was printed', async () => {
    const { code, killed, stdout } = await runCommand('list', 'dead')

    expect(killed).toBe(false)
    expect(code).toBe(0)
    expect(stdout).toMatch(/^Fila (aberta|pausada)[\s\S]*inscrição\(ões\)/m)
  })

  // Counterweight: ending early must not turn every run into a success.
  it('ends with exit code 1 when it was not understood', async () => {
    const { code, killed, stdout } = await runCommand('apagar')

    expect(killed).toBe(false)
    expect(code).toBe(1)
    expect(stdout).toContain('Uso: list')
  })
})
