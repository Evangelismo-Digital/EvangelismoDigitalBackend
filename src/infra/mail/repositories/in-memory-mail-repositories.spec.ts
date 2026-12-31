import { describe, it, expect } from 'vitest'
import { InMemoryEmailSuppressionRepository } from './in-memory-email-suppression.repository'
import { InMemoryMailChannelControlRepository } from './in-memory-mail-channel-control.repository'
import { isOk } from '@common/utils/result'

describe('InMemoryEmailSuppressionRepository', () => {
  it('normalizes email with trim and lowercase and stores reason and sourceEventId', async () => {
    const repo = new InMemoryEmailSuppressionRepository()

    await repo.upsertSuppression('  User@Test.COM  ', 'HARD_BOUNCE', 'evt-42')

    expect(repo.entries.get('user@test.com')).toEqual({
      reason: 'HARD_BOUNCE',
      sourceEventId: 'evt-42',
    })

    const hit = await repo.isSuppressed('  USER@test.com ')
    expect(isOk(hit) && hit.value).toBe(true)

    const miss = await repo.isSuppressed('other@test.com')
    expect(isOk(miss) && miss.value).toBe(false)
  })
})

describe('InMemoryMailChannelControlRepository', () => {
  it('handles missing state, exact expiry boundary, monotonic pause extension, consecutive failures, and recordSuccess', async () => {
    const repo = new InMemoryMailChannelControlRepository()
    const t0 = new Date('2026-12-30T12:00:00.000Z')
    const t1 = new Date('2026-12-30T12:30:00.000Z')
    const t2 = new Date('2026-12-30T13:00:00.000Z')
    const t3 = new Date('2026-12-30T14:00:00.000Z')

    const initial = await repo.getChannelState('brevo', t0)
    expect(isOk(initial) && initial.value).toEqual({
      channel: 'brevo',
      paused: false,
      pausedUntil: null,
      pauseReason: null,
      consecutiveFailures: 0,
    })

    // First pause until t2 -> consecutiveFailures = 1
    await repo.pauseChannel('brevo', t2, 'QUOTA_1')
    const active = await repo.getChannelState('brevo', t0)
    expect(isOk(active) && active.value).toEqual({
      channel: 'brevo',
      paused: true,
      pausedUntil: t2,
      pauseReason: 'QUOTA_1',
      consecutiveFailures: 1,
    })

    // Exact boundary now === pausedUntil -> NOT paused
    const boundary = await repo.getChannelState('brevo', t2)
    expect(isOk(boundary) && boundary.value).toEqual({
      channel: 'brevo',
      paused: false,
      pausedUntil: null,
      pauseReason: null,
      consecutiveFailures: 1,
    })

    // Shorter pause t1 < t2 keeps existing t2 and increments consecutiveFailures to 2
    await repo.pauseChannel('brevo', t1, 'QUOTA_SHORTER')
    const keptLonger = await repo.getChannelState('brevo', t0)
    expect(isOk(keptLonger)).toBe(true)
    if (isOk(keptLonger)) {
      expect(keptLonger.value.pausedUntil).toBe(t2)
      expect(keptLonger.value.pauseReason).toBe('QUOTA_SHORTER')
      expect(keptLonger.value.consecutiveFailures).toBe(2)
    }

    // Longer pause t3 > t2 advances pausedUntil to t3 and increments consecutiveFailures to 3
    await repo.pauseChannel('brevo', t3, 'QUOTA_LONGER')
    const extended = await repo.getChannelState('brevo', t0)
    expect(isOk(extended)).toBe(true)
    if (isOk(extended)) {
      expect(extended.value.pausedUntil).toBe(t3)
      expect(extended.value.consecutiveFailures).toBe(3)
    }

    // Equal timestamp pause replaces with the new Date instance (strict > check)
    const t3Copy = new Date(t3.getTime())
    await repo.pauseChannel('brevo', t3Copy, 'QUOTA_EQUAL')
    const equalPause = await repo.getChannelState('brevo', t0)
    expect(isOk(equalPause)).toBe(true)
    if (isOk(equalPause)) {
      expect(equalPause.value.pausedUntil).toBe(t3Copy)
      expect(equalPause.value.consecutiveFailures).toBe(4)
    }

    // recordSuccess resets pause and consecutiveFailures
    await repo.recordSuccess('brevo')
    const reset = await repo.getChannelState('brevo', t0)
    expect(isOk(reset) && reset.value).toEqual({
      channel: 'brevo',
      paused: false,
      pausedUntil: null,
      pauseReason: null,
      consecutiveFailures: 0,
    })
  })
})
