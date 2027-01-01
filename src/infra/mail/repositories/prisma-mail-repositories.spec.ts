import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@infra/database/prisma', async () => {
  const { fakePrismaTable } = await import('../../../testing/fake-prisma-table.js')
  let clock = 0
  return {
    prisma: {
      mailChannelControl: fakePrismaTable(() => ({}), 'channel'),
      emailSuppression: fakePrismaTable(() => ({ createdAt: new Date(++clock) }), 'email'),
    },
  }
})

import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { describeEmailSuppressionContract, describeMailChannelControlContract } from './mail-repositories.contract'
import { PrismaEmailSuppressionRepository } from './prisma-email-suppression.repository'
import { PrismaMailChannelControlRepository } from './prisma-mail-channel-control.repository'
import { prisma } from '@infra/database/prisma'
import type { fakePrismaTable } from '../../../testing/fake-prisma-table'

type FakeTable = ReturnType<typeof fakePrismaTable>
const tables = prisma as unknown as { mailChannelControl: FakeTable; emailSuppression: FakeTable }

beforeEach(() => {
  vi.restoreAllMocks()
  tables.mailChannelControl.clear()
  tables.emailSuppression.clear()
})

describeMailChannelControlContract('Prisma', () => new PrismaMailChannelControlRepository())
describeEmailSuppressionContract('Prisma', () => new PrismaEmailSuppressionRepository())

describe('what is written next to them', () => {
  it('counts the pauses in a row of a channel', async () => {
    const control = new PrismaMailChannelControlRepository()
    const failures = async () =>
      (await tables.mailChannelControl.findUnique({ where: { channel: 'brevo' } }))?.consecutiveFailures

    await control.pauseChannel('brevo', new Date(1_000), 'CREDENTIALS_REFUSED')
    await control.pauseChannel('brevo', new Date(2_000), 'CREDENTIALS_REFUSED')
    expect(await failures()).toBe(2)

    await control.reopenAfterProbe('brevo')
    expect(await failures()).toBe(0)
  })

  it('keeps the notice an address came from', async () => {
    const suppressions = new PrismaEmailSuppressionRepository()
    const source = async () =>
      (await tables.emailSuppression.findUnique({ where: { email: 'a@example.com' } }))?.sourceEventId

    await suppressions.upsertSuppression('a@example.com', 'SPAM')
    expect(await source()).toBeNull()
    await suppressions.upsertSuppression('a@example.com', 'SPAM', 'evt-1')
    await suppressions.upsertSuppression('a@example.com', 'SPAM')
    expect(await source()).toBe('evt-1')
  })
})

describe('with the database out', () => {
  const down = () => Promise.reject(new Error('connection refused'))
  const failure = { success: false, error: expect.any(DatabaseQueryError) as unknown }

  it('every operation answers the failure, never a guess', async () => {
    for (const table of Object.values(tables)) {
      vi.spyOn(table, 'findUnique').mockImplementation(down)
      vi.spyOn(table, 'findMany').mockImplementation(down)
      vi.spyOn(table, 'createMany').mockImplementation(down)
      vi.spyOn(table, 'updateMany').mockImplementation(down)
      vi.spyOn(table, 'deleteMany').mockImplementation(down)
    }
    const control = new PrismaMailChannelControlRepository()
    const suppressions = new PrismaEmailSuppressionRepository()

    expect(await control.getChannelState('brevo')).toMatchObject(failure)
    expect(await control.admit('brevo')).toMatchObject(failure)
    expect(await control.pauseChannel('brevo', new Date(), 'QUOTA_EXCEEDED')).toMatchObject(failure)
    expect(await control.reopenAfterProbe('brevo')).toMatchObject(failure)
    expect(await suppressions.findReason('a@example.com')).toMatchObject(failure)
    expect(await suppressions.upsertSuppression('a@example.com', 'SPAM')).toMatchObject(failure)
    expect(await suppressions.list(1)).toMatchObject(failure)
    expect(await suppressions.remove('a@example.com')).toMatchObject(failure)
  })
})
