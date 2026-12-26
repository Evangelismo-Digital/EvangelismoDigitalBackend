import { beforeEach, describe, expect, it } from 'vitest'
import { isOk, type Result } from '@common/utils/result'
import type { AppError } from '@common/errors/app-error'
import type { AuthenticationAuditRepository } from './authentication-audit-repository.interface'

export interface AuthenticationAuditUnderTest {
  create: () => Promise<AuthenticationAuditRepository> | AuthenticationAuditRepository
  /** Moves the date of one record. */
  date: (id: string, createdAt: Date) => Promise<void> | void
  ids: () => Promise<string[]> | string[]
}

function unwrap<T>(result: Result<T, AppError>): T {
  if (!isOk(result)) throw result.error
  return result.value
}

export function describeAuthenticationAuditContract(label: string, setup: AuthenticationAuditUnderTest): void {
  describe(`AuthenticationAuditRepository contract — ${label}`, () => {
    const CUTOFF = new Date('2026-06-25T12:00:00Z')
    let audits: AuthenticationAuditRepository

    beforeEach(async () => {
      audits = await setup.create()
    })

    async function recordAt(createdAt: string): Promise<string> {
      const { id } = unwrap(await audits.create({ status: 'SUCCESS' }))
      await setup.date(id, new Date(createdAt))
      return id
    }

    it('stores a login attempt with everything that was informed, and null for the rest', async () => {
      const informed = { status: 'INCORRECT_PASSWORD', ipAddress: '203.0.113.7', userAgent: 'Firefox' } as const

      expect(unwrap(await audits.create(informed))).toMatchObject({
        ...informed,
        userId: null,
        remotePort: null,
        origin: null,
        createdAt: expect.any(Date),
      })
    })

    it('erases what is older than the cutoff; a record of that very instant stays', async () => {
      await recordAt('2026-06-25T11:59:59.999Z')
      const sameInstant = await recordAt('2026-06-25T12:00:00.000Z')

      expect(unwrap(await audits.deleteOlderThan(CUTOFF, 10))).toBe(1)
      expect(await setup.ids()).toEqual([sameInstant])
    })

    it('erases at most one batch, the oldest first', async () => {
      const newest = await recordAt('2026-03-01T00:00:00Z')
      await recordAt('2026-01-01T00:00:00Z')
      await recordAt('2026-02-01T00:00:00Z')

      expect(unwrap(await audits.deleteOlderThan(CUTOFF, 2))).toBe(2)
      expect(await setup.ids()).toEqual([newest])
      expect(unwrap(await audits.deleteOlderThan(CUTOFF, 2))).toBe(1)
      expect(unwrap(await audits.deleteOlderThan(CUTOFF, 2))).toBe(0)
    })
  })
}
