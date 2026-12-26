/**
 * Regression — the opt-in of someone who had already sent the form was thrown away.
 *
 * What broke: a second form from the same address answers 409, and the submission
 * stopped there. Whoever ticked the box the second time was never subscribed, and
 * nothing recorded that they had asked.
 *
 * Returning it as a failure would not fix it either: a failed result rolls the
 * transaction back, and the opt-in with it.
 *
 * Defect: CTCT-SIGNUP-7 (risk accepted in the first delivery, closed 2026-12-26).
 */
import { describe, expect, it, vi } from 'vitest'
import { isOk } from '@common/utils/result'
import { InMemoryFormsSubmissionRepository } from '@modules/forms/repositories/in-memory-forms-submission.repository'
import { InMemoryMarketingConsentRepository } from '@modules/marketing/repositories/in-memory-marketing-consent.repository'
import { MarketingConsentRecorder } from '@modules/marketing/services/marketing-consent-recorder.service'
import { FormsSubmissionUseCase } from './forms-submission.service'

const maria = { name: 'Maria', lastName: 'Souza', email: 'maria@example.com', decisaoPorCristo: false }

function harness() {
  const forms = new InMemoryFormsSubmissionRepository()
  const consents = new InMemoryMarketingConsentRepository()
  const useCase = new FormsSubmissionUseCase(
    forms,
    { register: vi.fn() },
    {
      notificationEmailsEnabled: false,
      consentRecorder: new MarketingConsentRecorder(consents, '0b5f8a52-1d0e-4c55-9a3e-2f6b7d1c9e40'),
    },
  )
  return { forms, consents, useCase }
}

describe('someone who sends the form a second time', () => {
  it('has the opt-in saved on their form and queued for delivery', async () => {
    const h = harness()
    await h.useCase.execute(maria)

    const second = await h.useCase.execute({ ...maria, marketingOptIn: true })

    // A success, so that the transaction commits; the route turns it into the same 409.
    expect(isOk(second)).toBe(true)
    expect(second).toMatchObject({
      value: { kind: 'already_submitted', marketingSignup: { publicId: expect.any(String) } },
    })
    expect(h.consents.items).toMatchObject([{ email: 'maria@example.com', status: 'PENDING' }])
    expect(h.forms.items).toMatchObject([{ marketingOptIn: true, marketingOptInAt: expect.any(Date) }])
  })

  // Counterweight: an empty box is not an opt-in, and not an unsubscribe either.
  it('changes nothing when the box is left empty', async () => {
    const h = harness()
    await h.useCase.execute({ ...maria, marketingOptIn: true })
    const before = structuredClone(h.forms.items)

    const second = await h.useCase.execute(maria)

    expect(second).toMatchObject({ value: { kind: 'already_submitted', marketingSignup: null } })
    expect(h.consents.items).toHaveLength(1)
    expect(h.forms.items).toEqual(before)
  })
})
