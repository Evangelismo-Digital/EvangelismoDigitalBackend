/**
 * Regression — a late try put back someone who had already unsubscribed.
 *
 * What broke: the signup call re-subscribes whoever it is given, and Constant
 * Contact was only asked about the person after an UNCERTAIN write. A signup
 * waiting out an outage, a pause or a retry was sent as if nothing had happened in
 * between. Worse, an unsubscribed contact still reports its old list membership
 * (seen on the real API, 2026-12-26), so "already on the list" cannot be trusted
 * before the permission has been read.
 *
 * Why it mattered: e-mailing someone who asked to stop is the one mistake this
 * integration must not make.
 *
 * Defect: CTCT-SIGNUP-5 (risk accepted in the first delivery, closed 2026-12-26).
 */
import { describe, expect, it, vi } from 'vitest'
import { isOk, ok, Result } from '@common/utils/result'
import type { ConstantContactError } from '@infra/providers/constant-contact/errors/constant-contact-error'
import type { ContactLookup, SignUpResult } from '@infra/providers/constant-contact/constant-contact-api-client'
import { InMemoryMarketingConsentRepository } from '@modules/marketing/repositories/in-memory-marketing-consent.repository'
import { InMemoryMarketingQueueControlRepository } from '@modules/marketing/repositories/in-memory-marketing-queue-control.repository'
import { SyncMarketingSignupUseCase } from '@modules/marketing/services/sync-marketing-signup.service'

const OPTED_IN = Date.parse('2026-12-26T12:00:00Z')
const HOUR = 60 * 60 * 1000

async function deliverHoursLater(optedOutAt: Date) {
  let now = OPTED_IN
  const consents = new InMemoryMarketingConsentRepository(() => now)
  const saved = await consents.create({
    formSubmissionId: 1,
    email: 'maria@example.com',
    listId: 'list',
    source: 'forms.submit-form',
    consentTextVersion: 'v1',
  })
  if (!isOk(saved)) throw saved.error
  now += 6 * HOUR

  const signUp = vi.fn(async (): Promise<Result<SignUpResult, ConstantContactError>> =>
    ok({ outcome: 'updated', actionConflict: false }),
  )
  const contact: ContactLookup = { found: true, onList: true, permission: 'unsubscribed', optedOutAt }
  await new SyncMarketingSignupUseCase({
    listId: 'list',
    consents,
    control: new InMemoryMarketingQueueControlRepository(() => now),
    tokens: { getAccessToken: async () => ok('token'), invalidate: () => undefined },
    api: { signUp, findContact: async () => ok(contact) },
    preflight: { verify: async () => ok(undefined) },
    ring: async () => true,
    stopping: () => false,
    now: () => now,
    random: Math.random,
  }).execute(saved.value.publicId)
  return { signUp, signup: consents.items[0] }
}

describe('a signup delivered hours after the person opted in', () => {
  it('is dropped, without a call, when they unsubscribed in the meantime', async () => {
    const { signUp, signup } = await deliverHoursLater(new Date(OPTED_IN + HOUR))

    expect(signUp).not.toHaveBeenCalled()
    expect(signup).toMatchObject({ status: 'SUPERSEDED', lastReason: 'unsubscribed_after_opt_in' })
  })

  // Counterweight: refusing everyone who ever unsubscribed would ignore a genuine new opt-in.
  it('is still delivered when they had unsubscribed BEFORE opting in', async () => {
    const { signUp, signup } = await deliverHoursLater(new Date(OPTED_IN - HOUR))

    expect(signUp).toHaveBeenCalledTimes(1)
    expect(signup).toMatchObject({ status: 'SUCCEEDED', lastReason: 'updated' })
  })
})
