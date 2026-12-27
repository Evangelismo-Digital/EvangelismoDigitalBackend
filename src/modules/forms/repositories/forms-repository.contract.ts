import { beforeEach, describe, expect, it } from 'vitest'
import { isErr, isOk, type Result } from '@common/utils/result'
import type { AppError } from '@common/errors/app-error'
import { FormNotFoundError } from '@modules/forms/errors/form-not-found-error'
import type { FormsRepository, NewFormSubmission } from './forms-repository.interface'

function unwrap<T>(result: Result<T, AppError>): T {
  if (!isOk(result)) throw result.error
  return result.value
}

const form = (data: Partial<NewFormSubmission> = {}): NewFormSubmission => ({
  name: 'João',
  lastName: 'Conceição',
  email: 'joao@example.com',
  decisaoPorCristo: false,
  religiousDataConsent: false,
  marketingOptIn: false,
  ...data,
})

export function describeFormsRepositoryContract(
  label: string,
  create: () => Promise<FormsRepository> | FormsRepository,
): void {
  describe(`FormsRepository contract — ${label}`, () => {
    let forms: FormsRepository

    beforeEach(async () => {
      forms = await create()
    })

    it('gives back exactly what was sent, accents included', async () => {
      const sent = form({ phone: '21999998888', location: 'Niterói', ipAddress: '203.0.113.7', decisaoPorCristo: true })
      await forms.create(sent)
      await forms.create(form({ email: 'other@example.com' }))

      expect(unwrap(await forms.findByEmail('joao@example.com'))).toMatchObject(sent)
    })

    it('stores what was not informed as null', async () => {
      expect(unwrap(await forms.create(form()))).toMatchObject({ phone: null, location: null, ipAddress: null })
    })

    it('dates the opt-in when the box was ticked, and only then', async () => {
      const before = Date.now()
      const ticked = unwrap(await forms.create(form({ marketingOptIn: true })))
      const unticked = unwrap(await forms.create(form({ email: 'other@example.com' })))

      expect(ticked.marketingOptIn).toBe(true)
      expect(ticked.marketingOptInAt?.getTime()).toBeGreaterThanOrEqual(before)
      expect(unticked).toMatchObject({ marketingOptIn: false, marketingOptInAt: null })
    })

    it('keeps the proof of the religious-data consent, date and text version, only when it was given', async () => {
      const before = Date.now()
      const given = unwrap(await forms.create(form({ decisaoPorCristo: true, religiousDataConsent: true })))
      const notGiven = unwrap(await forms.create(form({ email: 'other@example.com' })))

      expect(given).toMatchObject({ religiousDataConsent: true, religiousDataConsentTextVersion: '2026-12-v1' })
      expect(given.religiousDataConsentAt?.getTime()).toBeGreaterThanOrEqual(before)
      expect(notGiven).toMatchObject({
        religiousDataConsent: false,
        religiousDataConsentAt: null,
        religiousDataConsentTextVersion: null,
      })
    })

    it('records a later opt-in on that form only, changing nothing else', async () => {
      const first = unwrap(await forms.create(form()))
      await forms.create(form({ email: 'other@example.com' }))

      unwrap(await forms.recordMarketingOptIn(first.id))

      const after = unwrap(await forms.findByEmail(first.email))
      expect(after.marketingOptInAt).toBeInstanceOf(Date)
      expect({ ...after, updatedAt: first.updatedAt }).toEqual({
        ...first,
        marketingOptIn: true,
        marketingOptInAt: after.marketingOptInAt,
      })
      expect(unwrap(await forms.findByEmail('other@example.com')).marketingOptIn).toBe(false)
    })

    it('refuses an opt-in on a form that no longer exists, touching no other', async () => {
      await forms.create(form())

      const result = await forms.recordMarketingOptIn(2_000_000_000)

      expect(isErr(result) && result.error).toBeInstanceOf(FormNotFoundError)
      expect(unwrap(await forms.findByEmail('joao@example.com')).marketingOptIn).toBe(false)
    })

    it('says "not found" for an unknown address', async () => {
      const result = await forms.findByEmail('nobody@example.com')

      expect(isErr(result) && result.error).toBeInstanceOf(FormNotFoundError)
    })
  })
}
