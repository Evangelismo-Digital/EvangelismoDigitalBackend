import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { err } from '@common/utils/result'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { CTCT_CREDENTIAL_ID } from '@infra/providers/constant-contact/encrypted-token-store'
import { InMemoryConstantContactCredentialRepository } from '@modules/marketing/repositories/in-memory-constant-contact-credential.repository'
import { InMemoryMarketingConsentRepository } from '@modules/marketing/repositories/in-memory-marketing-consent.repository'
import { InMemoryMarketingQueueControlRepository } from '@modules/marketing/repositories/in-memory-marketing-queue-control.repository'
import { readMarketingQueueState } from './read-marketing-queue-state'

const MINUTE = 60_000
const sealed = { ciphertext: 'c', iv: 'i', authTag: 't' } as never

describe('readMarketingQueueState', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2026-12-26T12:00:00Z') })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function harness() {
    const stores = {
      consents: new InMemoryMarketingConsentRepository(),
      control: new InMemoryMarketingQueueControlRepository(),
      credentials: new InMemoryConstantContactCredentialRepository(),
    }
    await stores.consents.create({
      formSubmissionId: 1,
      email: 'a@example.com',
      listId: 'list',
      source: 'forms.submit-form',
      consentTextVersion: 'v1',
    })
    return stores
  }

  it('reports the longest wait and the age of the tokens, in seconds, while the queue is open', async () => {
    const stores = await harness()
    await stores.credentials.save(CTCT_CREDENTIAL_ID, { refresh: sealed, access: null, renewedAt: new Date() }, null)
    vi.advanceTimersByTime(90_000)

    expect(await readMarketingQueueState(stores)).toEqual({
      overdueSeconds: 90,
      pausedByHandSeconds: 0,
      blockedReason: null,
      tokenAgeSeconds: 90,
    })
  })

  it.each([
    ['no tokens were ever saved', false],
    ['tokens were saved but never renewed', true],
  ])('reports token age 0 when %s', async (_label, saved) => {
    const stores = await harness()
    if (saved) {
      await stores.credentials.save(CTCT_CREDENTIAL_ID, { refresh: sealed, access: null, renewedAt: null }, null)
    }

    expect(await readMarketingQueueState(stores)).toMatchObject({ tokenAgeSeconds: 0 })
  })

  it.each([
    ['invalid_grant', 'invalid_grant'],
    ['target_mismatch', 'target_mismatch'],
    ['throttled', null],
    ['quota_exceeded', null],
    ['outage', null],
  ])('paused for %s: nothing is overdue, and it is blocked by %s', async (reason, blockedReason) => {
    const stores = await harness()
    await stores.control.pauseFor(60 * MINUTE, reason)
    vi.advanceTimersByTime(MINUTE)

    expect(await readMarketingQueueState(stores)).toMatchObject({ overdueSeconds: 0, blockedReason })
  })

  it('paused by hand: says for how long, and does not call it blocked', async () => {
    const stores = await harness()
    await stores.control.pauseByHand()
    vi.advanceTimersByTime(MINUTE)

    expect(await readMarketingQueueState(stores)).toMatchObject({
      overdueSeconds: 0,
      pausedByHandSeconds: 60,
      blockedReason: null,
    })
  })

  it.each([
    ['control', 'gate'],
    ['consents', 'oldestDueMs'],
    ['control', 'pausedByHandForMs'],
    ['credentials', 'load'],
  ] as const)('has no news when the database does not answer (%s.%s)', async (store, method) => {
    const stores = await harness()
    const broken = vi.spyOn(stores[store], method as never) as unknown as Mock
    broken.mockResolvedValueOnce(err(new DatabaseQueryError()))

    expect(await readMarketingQueueState(stores)).toBeNull()
  })
})
