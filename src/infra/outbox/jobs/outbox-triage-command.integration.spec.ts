/** Integration — `npm run outbox:triage` as an operator runs it: the real process, on real Postgres and Redis. */
import { execFile } from 'node:child_process'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '@infra/database/prisma'
import { closeOutboxDispatchQueue, getOutboxDispatchQueue } from '@infra/outbox/queue/outbox-dispatch-queue'
import { closeAllRedisConnections } from '@infra/redis/clients/clients'

const DAY = 24 * 60 * 60 * 1_000
const ago = (days: number) => new Date(Date.now() - days * DAY)

function triage(...args: string[]) {
  return new Promise<{ code: unknown; output: string }>((resolve) => {
    execFile(
      process.execPath,
      ['--import', 'tsx', 'scripts/outbox-triage.ts', ...args],
      { timeout: 15_000 },
      (error, stdout, stderr) => {
        resolve({ code: error?.code ?? 0, output: stdout + stderr })
      },
    )
  })
}

const addFailed = async (daysAgo = 0) =>
  (
    await prisma.outboxEvent.create({
      data: {
        type: 'FormVisitorEmailRequested',
        status: 'FAILED',
        payload: { name: 'Mariazinha', email: 'maria@example.com', decisaoPorCristo: true },
        attempts: 5,
        failedAt: ago(daysAgo),
        lastErrorCode: 'PROVIDER_PERMANENT',
      },
    })
  ).publicId
const statusOf = async (publicId: string) =>
  (await prisma.outboxEvent.findUnique({ where: { publicId } }))?.status ?? 'erased'

async function clean() {
  await prisma.outboxEvent.deleteMany()
  await prisma.emailSuppression.deleteMany()
  await getOutboxDispatchQueue().obliterate({ force: true })
}

beforeEach(clean)
afterAll(async () => {
  await clean()
  await closeOutboxDispatchQueue()
  await closeAllRedisConnections()
  await prisma.$disconnect()
})

describe('outbox:triage', { timeout: 40_000 }, () => {
  it('lists why each e-mail failed, without showing whose it is', async () => {
    const publicId = await addFailed()

    const { code, output } = await triage('list')

    expect(code).toBe(0)
    expect(output).toContain(publicId)
    expect(output).toContain('PROVIDER_PERMANENT')
    expect(output).not.toMatch(/Mariazinha|maria@example\.com|decisao/)
  })

  it('retry leaves the job in the queue before the process ends', async () => {
    const publicId = await addFailed()

    const { code, output } = await triage('retry', publicId)

    expect([code, output]).toEqual([0, expect.stringContaining('enfileirado')])
    expect(await statusOf(publicId)).toBe('PENDING')
    expect((await getOutboxDispatchQueue().getJob(publicId))?.data).toEqual({ publicId })
  })

  it('retry-all reopens all of them and says they leave gradually', async () => {
    const all = [await addFailed(), await addFailed()]

    const { output } = await triage('retry-all')

    expect(output).toContain('2 eventos reabertos')
    expect(await Promise.all(all.map(statusOf))).toEqual(['PENDING', 'PENDING'])
    expect(await getOutboxDispatchQueue().getWaitingCount()).toBe(0)
  })

  it('purge-failed erases only what is older than the days given', async () => {
    const [old, recent] = [await addFailed(3.1), await addFailed(2.9)]

    await triage('purge-failed', '3')

    expect([await statusOf(old), await statusOf(recent)]).toEqual(['erased', 'FAILED'])
  })

  it.each([
    ['purge-failed', '0'],
    ['purge-failed', 'all'],
    ['retry', ''],
    ['delete-everything', ''],
  ])('refuses "%s %s", explains the commands and changes nothing', async (command, argument) => {
    const publicId = await addFailed(30)

    const { code, output } = await triage(command, argument)

    expect(code).toBe(1)
    expect(output).toContain('Uso: outbox-triage')
    expect(await statusOf(publicId)).toBe('FAILED')
  })

  it('shows the suppressed addresses and lets one go', async () => {
    await prisma.emailSuppression.create({ data: { email: 'maria@example.com', reason: 'SPAM' } })

    expect((await triage('suppressed')).output).toMatch(/maria@example\.com.*SPAM/)
    expect(await triage('unsuppress', 'Maria@Example.com')).toMatchObject({ code: 0 })
    expect(await prisma.emailSuppression.count()).toBe(0)
    expect(await triage('unsuppress', 'maria@example.com')).toMatchObject({ code: 1 })
  })
})
