import { describe, it, expect, vi, beforeEach } from 'vitest'

const { channelFindUnique, channelUpsert, suppressionFindUnique, suppressionUpsert } = vi.hoisted(() => ({
  channelFindUnique: vi.fn(),
  channelUpsert: vi.fn(),
  suppressionFindUnique: vi.fn(),
  suppressionUpsert: vi.fn(),
}))

vi.mock('@infra/database/prisma', () => ({
  prisma: {
    mailChannelControl: { findUnique: channelFindUnique, upsert: channelUpsert },
    emailSuppression: { findUnique: suppressionFindUnique, upsert: suppressionUpsert },
  },
}))

import { PrismaMailChannelControlRepository } from './prisma-mail-channel-control.repository'
import { PrismaEmailSuppressionRepository } from './prisma-email-suppression.repository'
import { isErr, isOk } from '@common/utils/result'

describe('PrismaMailChannelControlRepository & PrismaEmailSuppressionRepository', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('PrismaMailChannelControlRepository covers paused, unpaused, missing, upsert, recordSuccess, and DB errors', async () => {
    const repo = new PrismaMailChannelControlRepository()
    const now = new Date('2026-12-30T12:00:00.000Z')
    const future = new Date('2026-12-30T13:00:00.000Z')
    const past = new Date('2026-12-30T11:00:00.000Z')

    channelFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ pausedUntil: future, pauseReason: 'QUOTA', consecutiveFailures: 2 })
      .mockResolvedValueOnce({ pausedUntil: past, pauseReason: 'OLD', consecutiveFailures: 1 })
      .mockRejectedValueOnce(new Error('db down'))

    const missing = await repo.getChannelState('brevo', now)
    expect(isOk(missing) && missing.value.paused).toBe(false)

    const paused = await repo.getChannelState('brevo', now)
    expect(isOk(paused) && paused.value).toEqual({
      channel: 'brevo',
      paused: true,
      pausedUntil: future,
      pauseReason: 'QUOTA',
      consecutiveFailures: 2,
    })

    const expired = await repo.getChannelState('brevo', now)
    expect(isOk(expired) && expired.value.paused).toBe(false)
    expect(isErr(await repo.getChannelState('brevo', now))).toBe(true)

    channelUpsert.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('db'))
    expect(isOk(await repo.pauseChannel('brevo', future, 'QUOTA'))).toBe(true)
    expect(isErr(await repo.pauseChannel('brevo', future, 'QUOTA'))).toBe(true)

    channelUpsert.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('db'))
    expect(isOk(await repo.recordSuccess('brevo'))).toBe(true)
    expect(isErr(await repo.recordSuccess('brevo'))).toBe(true)
  })

  it('PrismaEmailSuppressionRepository covers isSuppressed, upsertSuppression (with/without sourceEventId), and DB errors', async () => {
    const repo = new PrismaEmailSuppressionRepository()

    suppressionFindUnique
      .mockResolvedValueOnce({ id: 1 })
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('db'))

    expect(isOk(await repo.isSuppressed('  A@B.com ')) && (await repo.isSuppressed('x@y.com'))).toBeTruthy()
    expect(isErr(await repo.isSuppressed('z@y.com'))).toBe(true)

    suppressionUpsert.mockResolvedValueOnce({}).mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('db'))
    expect(isOk(await repo.upsertSuppression('a@b.com', 'HARD_BOUNCE', 'msg-1'))).toBe(true)
    expect(isOk(await repo.upsertSuppression('a@b.com', 'SPAM'))).toBe(true)
    expect(isErr(await repo.upsertSuppression('a@b.com', 'BLOCKED'))).toBe(true)
  })
})
