import { beforeEach, describe, expect, it } from 'vitest'
import { isOk, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import type { IEmailSuppressionRepository } from './email-suppression-repository.interface'
import type { IMailChannelControlRepository } from './mail-channel-control-repository.interface'

function unwrap<T>(result: Result<T, AppError>): T {
  if (!isOk(result)) throw result.error
  return result.value
}

const NOW = new Date('2026-12-31T12:00:00.000Z')
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)

export function describeMailChannelControlContract(
  label: string,
  create: () => Promise<IMailChannelControlRepository> | IMailChannelControlRepository,
): void {
  describe(`MailChannelControlRepository contract — ${label}`, () => {
    let control: IMailChannelControlRepository

    beforeEach(async () => {
      control = await create()
    })

    const state = async (now = NOW) => unwrap(await control.getChannelState('brevo', now))
    const admit = async (now = NOW) => unwrap(await control.admit('brevo', now))

    it('is open until something pauses it, and each channel on its own', async () => {
      expect(await state()).toEqual({ status: 'open' })
      expect(await admit()).toEqual({ kind: 'open' })

      unwrap(await control.pauseChannel('cloudflare-worker', at(60), 'QUOTA_EXCEEDED'))

      expect(await admit()).toEqual({ kind: 'open' })
    })

    it('opens by itself when a quota pause is over', async () => {
      unwrap(await control.pauseChannel('brevo', at(60), 'QUOTA_EXCEEDED'))

      expect(await state()).toEqual({ status: 'paused', reason: 'QUOTA_EXCEEDED', until: at(60), probeDue: false })
      expect(await admit(at(59))).toEqual({ kind: 'closed', until: at(60), reason: 'QUOTA_EXCEEDED' })
      expect(await admit(at(60))).toEqual({ kind: 'open' })
      expect(await state(at(60))).toEqual({ status: 'open' })
    })

    it('keeps the longer of two pauses, with its own reason', async () => {
      unwrap(await control.pauseChannel('brevo', at(60), 'QUOTA_EXCEEDED'))
      unwrap(await control.pauseChannel('brevo', at(15), 'CREDENTIALS_REFUSED'))
      expect(await state()).toMatchObject({ reason: 'QUOTA_EXCEEDED', until: at(60) })

      unwrap(await control.pauseChannel('brevo', at(90), 'CREDENTIALS_REFUSED'))
      expect(await state()).toMatchObject({ reason: 'CREDENTIALS_REFUSED', until: at(90) })
    })

    describe('after refused credentials', () => {
      beforeEach(async () => {
        unwrap(await control.pauseChannel('brevo', at(15), 'CREDENTIALS_REFUSED'))
      })

      it('lets nothing through before the wait is over', async () => {
        expect(await admit(at(14))).toEqual({ kind: 'closed', until: at(15), reason: 'CREDENTIALS_REFUSED' })
      })

      it('then stays paused, and lets a single e-mail find out every 15 minutes', async () => {
        expect(await state(at(15))).toMatchObject({ status: 'paused', probeDue: true })

        const admissions = await Promise.all([admit(at(15)), admit(at(15)), admit(at(15))])

        expect(admissions.filter(({ kind }) => kind === 'probe')).toHaveLength(1)
        expect(admissions.filter(({ kind }) => kind === 'closed')).toHaveLength(2)
        expect(await admit(at(29))).toEqual({ kind: 'closed', until: at(30), reason: 'CREDENTIALS_REFUSED' })
        expect(await admit(at(30))).toEqual({ kind: 'probe' })
      })

      it('reopens when the probe was accepted', async () => {
        unwrap(await control.reopenAfterProbe('brevo'))

        expect(await state()).toEqual({ status: 'open' })
        // And can be paused again.
        unwrap(await control.pauseChannel('brevo', at(15), 'CREDENTIALS_REFUSED'))
        expect(await state()).toMatchObject({ status: 'paused' })
      })
    })

    it('does not reopen a channel that is out of quota', async () => {
      unwrap(await control.pauseChannel('brevo', at(60), 'QUOTA_EXCEEDED'))

      unwrap(await control.reopenAfterProbe('brevo'))

      expect(await state()).toMatchObject({ reason: 'QUOTA_EXCEEDED', until: at(60) })
    })
  })
}

export function describeEmailSuppressionContract(
  label: string,
  create: () => Promise<IEmailSuppressionRepository> | IEmailSuppressionRepository,
): void {
  describe(`EmailSuppressionRepository contract — ${label}`, () => {
    let suppressions: IEmailSuppressionRepository

    beforeEach(async () => {
      suppressions = await create()
    })

    const reasonOf = async (email: string) => unwrap(await suppressions.findReason(email))

    it('knows an address whatever its case or spaces, and no other', async () => {
      unwrap(await suppressions.upsertSuppression('  Maria@Example.COM ', 'SPAM', 'evt-1'))

      expect(await reasonOf(' MARIA@example.com')).toBe('SPAM')
      expect(await reasonOf('joao@example.com')).toBeNull()
    })

    it.each([
      ['SPAM', 'HARD_BOUNCE', 'HARD_BOUNCE'],
      ['BLOCKED', 'INVALID_EMAIL', 'INVALID_EMAIL'],
      ['SPAM', 'BLOCKED', 'BLOCKED'],
      ['HARD_BOUNCE', 'SPAM', 'HARD_BOUNCE'],
      ['INVALID_EMAIL', 'BLOCKED', 'INVALID_EMAIL'],
      ['HARD_BOUNCE', 'INVALID_EMAIL', 'INVALID_EMAIL'],
    ] as const)('%s and then %s leave %s', async (first, second, expected) => {
      unwrap(await suppressions.upsertSuppression('maria@example.com', first))
      unwrap(await suppressions.upsertSuppression('maria@example.com', second, 'evt-2'))

      expect(await reasonOf('maria@example.com')).toBe(expected)
      expect(unwrap(await suppressions.list(10))).toHaveLength(1)
    })

    it('lists the newest first, up to the limit', async () => {
      for (const name of ['a', 'b', 'c']) {
        unwrap(await suppressions.upsertSuppression(`${name}@example.com`, 'SPAM'))
      }

      const listed = unwrap(await suppressions.list(2))

      expect(listed.map(({ email }) => email)).toEqual(['c@example.com', 'b@example.com'])
      expect(listed[0]).toEqual({ email: 'c@example.com', reason: 'SPAM', createdAt: expect.any(Date) as Date })
    })

    it('lets one address go and no other, and says whether it was there', async () => {
      unwrap(await suppressions.upsertSuppression('maria@example.com', 'SPAM'))
      unwrap(await suppressions.upsertSuppression('joao@example.com', 'HARD_BOUNCE'))

      expect(unwrap(await suppressions.remove(' Maria@example.com'))).toBe(true)
      expect(await reasonOf('maria@example.com')).toBeNull()
      expect(unwrap(await suppressions.remove('maria@example.com'))).toBe(false)
      expect(await reasonOf('joao@example.com')).toBe('HARD_BOUNCE')
    })
  })
}
