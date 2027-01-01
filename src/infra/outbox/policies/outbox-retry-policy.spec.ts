import { describe, it, expect } from 'vitest'
import { OUTBOX_ERROR_CODES, computeOutboxNextAttemptAt, computeQuotaResumeAt } from './outbox-retry-policy'
import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'

describe('outbox-retry-policy', () => {
  describe('OUTBOX_ERROR_CODES', () => {
    it('exports expected canonical error codes', () => {
      expect(OUTBOX_ERROR_CODES).toEqual({
        PROVIDER_PERMANENT: 'PROVIDER_PERMANENT',
        TRANSIENT_EXHAUSTED: 'TRANSIENT_EXHAUSTED',
        TRANSIENT_RETRY: 'TRANSIENT_RETRY',
        ENQUEUE_FAILED: 'ENQUEUE_FAILED',
        WORKER_LOST: 'WORKER_LOST',
        UNKNOWN_EVENT_TYPE: 'UNKNOWN_EVENT_TYPE',
        PAYLOAD_INVALID: 'PAYLOAD_INVALID',
        QUOTA_EXCEEDED: 'QUOTA_EXCEEDED',
        CREDENTIALS_REFUSED: 'CREDENTIALS_REFUSED',
      })
    })
  })

  describe('computeOutboxNextAttemptAt', () => {
    const now = new Date('2026-12-30T12:00:00.000Z')

    it('returns now immediately when completedAttempts < 1 (boundary 0 and negative)', () => {
      expect(computeOutboxNextAttemptAt(0, now, () => 0)).toBe(now)
      expect(computeOutboxNextAttemptAt(-1, now, () => 0)).toBe(now)
    })

    it('computes exact base delay when randomFn returns 0 and 70% delay when randomFn returns 1', () => {
      const delays = OUTBOX_CONSTANTS.RECOVERY.RETRY_BASE_DELAYS_MS

      for (let attempt = 1; attempt <= delays.length; attempt++) {
        const baseMs = delays[attempt - 1]
        const noJitter = computeOutboxNextAttemptAt(attempt, now, () => 0)
        const maxJitter = computeOutboxNextAttemptAt(attempt, now, () => 1)

        expect(noJitter).toEqual(new Date(now.getTime() + baseMs))
        expect(maxJitter).toEqual(new Date(now.getTime() + Math.round(baseMs * 0.7)))
      }
    })

    it('clamps randomFn values outside [0, 1]', () => {
      const baseMs = OUTBOX_CONSTANTS.RECOVERY.RETRY_BASE_DELAYS_MS[0]

      expect(computeOutboxNextAttemptAt(1, now, () => -5)).toEqual(new Date(now.getTime() + baseMs))
      expect(computeOutboxNextAttemptAt(1, now, () => 5)).toEqual(new Date(now.getTime() + Math.round(baseMs * 0.7)))
    })

    it('returns null when completedAttempts exceeds configured schedule length', () => {
      const maxSteps = OUTBOX_CONSTANTS.RECOVERY.RETRY_BASE_DELAYS_MS.length
      expect(computeOutboxNextAttemptAt(maxSteps + 1, now, () => 0)).toBeNull()
      expect(computeOutboxNextAttemptAt(maxSteps + 2, now, () => 0)).toBeNull()
    })
  })

  describe('computeQuotaResumeAt', () => {
    it('honors positive retryAfterMs directly from now', () => {
      const now = new Date('2026-12-30T10:00:00.000Z')
      const resumeAt = computeQuotaResumeAt(now, 120_000)

      expect(resumeAt).toEqual(new Date('2026-12-30T10:02:00.000Z'))
    })

    it('ignores zero and negative retryAfterMs and falls back to next UTC midnight + 5 min buffer', () => {
      const now = new Date('2026-12-30T10:00:00.000Z')
      const expected = new Date('2026-12-31T00:05:00.000Z')

      expect(computeQuotaResumeAt(now, 0)).toEqual(expected)
      expect(computeQuotaResumeAt(now, -10_000)).toEqual(expected)
      expect(computeQuotaResumeAt(now, undefined)).toEqual(expected)
    })

    it('enforces minimum 15-minute quota pause when next UTC midnight + 5 min is closer than 15 minutes', () => {
      const nearMidnight = new Date('2026-12-30T23:55:00.000Z')
      const resumeAt = computeQuotaResumeAt(nearMidnight)

      // 23:55 + 15 min = 00:10 > 00:05
      expect(resumeAt).toEqual(new Date('2026-12-31T00:10:00.000Z'))
    })

    it('uses next UTC midnight + 5 min when it is further than 15 minutes away', () => {
      const beforeThreshold = new Date('2026-12-30T23:45:00.000Z')
      const resumeAt = computeQuotaResumeAt(beforeThreshold)

      // 23:45 + 15 min = 00:00 < 00:05
      expect(resumeAt).toEqual(new Date('2026-12-31T00:05:00.000Z'))
    })
  })
})
