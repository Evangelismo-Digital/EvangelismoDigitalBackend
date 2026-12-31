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

  it('PrismaMailChannelControlRepository covers paused, unpaused, null pausedUntil, exact boundary, missing, upsert, recordSuccess, and DB errors', async () => {
    const repo = new PrismaMailChannelControlRepository()
    const now = new Date('2026-12-30T12:00:00.000Z')
    const future = new Date('2026-12-30T13:00:00.000Z')
    const past = new Date('2026-12-30T11:00:00.000Z')

    channelFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ pausedUntil: null, pauseReason: null, consecutiveFailures: 0 })
      .mockResolvedValueOnce({ pausedUntil: now, pauseReason: 'BOUNDARY', consecutiveFailures: 3 })
      .mockResolvedValueOnce({ pausedUntil: future, pauseReason: 'QUOTA', consecutiveFailures: 2 })
      .mockResolvedValueOnce({ pausedUntil: past, pauseReason: 'OLD', consecutiveFailures: 1 })
      .mockRejectedValueOnce(new Error('db down'))

    const missing = await repo.getChannelState('brevo', now)
    expect(channelFindUnique).toHaveBeenLastCalledWith({ where: { channel: 'brevo' } })
    expect(isOk(missing) && missing.value).toEqual({
      channel: 'brevo',
      paused: false,
      pausedUntil: null,
      pauseReason: null,
      consecutiveFailures: 0,
    })

    const unpausedNull = await repo.getChannelState('cloudflare-worker', now)
    expect(channelFindUnique).toHaveBeenLastCalledWith({ where: { channel: 'cloudflare-worker' } })
    expect(isOk(unpausedNull) && unpausedNull.value).toEqual({
      channel: 'cloudflare-worker',
      paused: false,
      pausedUntil: null,
      pauseReason: null,
      consecutiveFailures: 0,
    })

    const exactBoundary = await repo.getChannelState('brevo', now)
    expect(isOk(exactBoundary) && exactBoundary.value).toEqual({
      channel: 'brevo',
      paused: false,
      pausedUntil: null,
      pauseReason: null,
      consecutiveFailures: 3,
    })

    const paused = await repo.getChannelState('brevo', now)
    expect(isOk(paused) && paused.value).toEqual({
      channel: 'brevo',
      paused: true,
      pausedUntil: future,
      pauseReason: 'QUOTA',
      consecutiveFailures: 2,
    })

    const expired = await repo.getChannelState('brevo', now)
    expect(isOk(expired) && expired.value).toEqual({
      channel: 'brevo',
      paused: false,
      pausedUntil: null,
      pauseReason: null,
      consecutiveFailures: 1,
    })

    expect(isErr(await repo.getChannelState('brevo', now))).toBe(true)

    channelUpsert.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('db'))
    expect(isOk(await repo.pauseChannel('brevo', future, 'QUOTA'))).toBe(true)
    expect(channelUpsert).toHaveBeenLastCalledWith({
      where: { channel: 'brevo' },
      create: { channel: 'brevo', pausedUntil: future, pauseReason: 'QUOTA', consecutiveFailures: 1 },
      update: {
        pausedUntil: future,
        pauseReason: 'QUOTA',
        consecutiveFailures: { increment: 1 },
      },
    })
    expect(isErr(await repo.pauseChannel('brevo', future, 'QUOTA'))).toBe(true)

    channelUpsert.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('db'))
    expect(isOk(await repo.recordSuccess('brevo'))).toBe(true)
    expect(channelUpsert).toHaveBeenLastCalledWith({
      where: { channel: 'brevo' },
      create: { channel: 'brevo', pausedUntil: null, pauseReason: null, consecutiveFailures: 0 },
      update: { pausedUntil: null, pauseReason: null, consecutiveFailures: 0 },
    })
    expect(isErr(await repo.recordSuccess('brevo'))).toBe(true)
  })

  it('PrismaEmailSuppressionRepository covers exact query args, normalization, boolean results, upsertSuppression, and DB errors', async () => {
    const repo = new PrismaEmailSuppressionRepository()

    suppressionFindUnique
      .mockResolvedValueOnce({ id: 1 })
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('db'))

    const suppressed = await repo.isSuppressed('  A@B.com ')
    expect(suppressionFindUnique).toHaveBeenLastCalledWith({
      where: { email: 'a@b.com' },
      select: { id: true },
    })
    expect(isOk(suppressed) && suppressed.value).toBe(true)

    const notSuppressed = await repo.isSuppressed('X@Y.com')
    expect(suppressionFindUnique).toHaveBeenLastCalledWith({
      where: { email: 'x@y.com' },
      select: { id: true },
    })
    expect(isOk(notSuppressed) && notSuppressed.value).toBe(false)

    expect(isErr(await repo.isSuppressed('z@y.com'))).toBe(true)

    suppressionUpsert.mockResolvedValueOnce({}).mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('db'))

    expect(isOk(await repo.upsertSuppression('  A@B.com ', 'HARD_BOUNCE', 'msg-1'))).toBe(true)
    expect(suppressionUpsert).toHaveBeenLastCalledWith({
      where: { email: 'a@b.com' },
      create: { email: 'a@b.com', reason: 'HARD_BOUNCE', sourceEventId: 'msg-1' },
      update: { reason: 'HARD_BOUNCE', sourceEventId: 'msg-1' },
    })

    expect(isOk(await repo.upsertSuppression('  A@B.com ', 'SPAM'))).toBe(true)
    expect(suppressionUpsert).toHaveBeenLastCalledWith({
      where: { email: 'a@b.com' },
      create: { email: 'a@b.com', reason: 'SPAM', sourceEventId: null },
      update: { reason: 'SPAM' },
    })

    expect(isErr(await repo.upsertSuppression('a@b.com', 'BLOCKED'))).toBe(true)
  })
})
