/**
 * Regression — a worker that died mid-try left no trace of it.
 *
 * What broke: a try was counted when its RESULT was saved. A worker killed between
 * the call and the save had tried without anyone knowing, so a signup that kills
 * its worker would be tried forever, never reaching the limit.
 *
 * Now the try is counted when the signup is borrowed, before anything is sent.
 *
 * Defect: CTCT-SIGNUP-6 (risk accepted in the first delivery, closed 2026-12-26).
 */
import { describe, expect, it, vi } from 'vitest'
import { isOk, ok } from '@common/utils/result'
import { MAX_TRIES } from '@modules/marketing/domain/signup-retry-policy'
import { LEASE_MS } from '@modules/marketing/repositories/marketing-consent-repository.interface'
import { InMemoryMarketingConsentRepository } from '@modules/marketing/repositories/in-memory-marketing-consent.repository'
import { InMemoryMarketingQueueControlRepository } from '@modules/marketing/repositories/in-memory-marketing-queue-control.repository'
import { SyncMarketingSignupUseCase } from './sync-marketing-signup.service'

vi.mock('@infra/sentry/capture', () => ({ captureError: vi.fn() }))

const HOUR = 60 * 60 * 1000

async function harness() {
  let now = Date.parse('2026-12-26T12:00:00Z')
  const consents = new InMemoryMarketingConsentRepository(() => now)
  const saved = await consents.create({
    formSubmissionId: 1,
    email: 'maria@example.com',
    listId: 'list',
    source: 'forms.submit-form',
    consentTextVersion: 'v1',
  })
  if (!isOk(saved)) throw saved.error
  const { publicId } = saved.value
  let dies = true
  const findContact = vi.fn(() =>
    dies ? new Promise<never>(() => undefined) : Promise.resolve(ok({ found: false as const })),
  )
  const useCase = new SyncMarketingSignupUseCase({
    listId: 'list',
    consents,
    control: new InMemoryMarketingQueueControlRepository(() => now),
    tokens: { getAccessToken: async () => ok('token'), invalidate: () => undefined },
    api: { findContact, signUp: async () => ok({ outcome: 'created', actionConflict: false }) },
    preflight: { verify: async () => ok(undefined) },
    ring: async () => true,
    stopping: () => false,
    now: () => now,
    random: Math.random,
  })
  return {
    findContact,
    signup: () => consents.items[0],
    /** Tries, and never hears back: what the store sees when the process is killed. */
    dieTrying: async () => {
      const calls = findContact.mock.calls.length
      void useCase.execute(publicId)
      await vi.waitFor(() => expect(findContact).toHaveBeenCalledTimes(calls + 1))
      now += LEASE_MS + 8 * HOUR
    },
    tryAgain: () => {
      dies = false
      return useCase.execute(publicId)
    },
  }
}

describe('a signup whose worker dies in the middle of a try', () => {
  it('counts every one of those tries, and gives up at the limit without calling again', async () => {
    const h = await harness()

    for (let tries = 1; tries <= MAX_TRIES; tries++) {
      await h.dieTrying()
      expect(h.signup().attempts).toBe(tries)
    }
    await h.tryAgain()

    expect(h.signup()).toMatchObject({ status: 'DEAD', lastReason: 'worker_crashed' })
    expect(h.findContact).toHaveBeenCalledTimes(MAX_TRIES)
  })

  // Counterweight: one crash must not cost the person their signup.
  it('is still delivered by the next worker after a crash', async () => {
    const h = await harness()

    await h.dieTrying()
    await h.tryAgain()

    expect(h.signup()).toMatchObject({ status: 'SUCCEEDED', attempts: 2 })
  })
})
