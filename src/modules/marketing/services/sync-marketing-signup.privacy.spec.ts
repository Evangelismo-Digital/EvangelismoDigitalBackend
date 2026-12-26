/**
 * Privacy — nothing personal or secret reaches a log line, a Sentry report or
 * the reasons stored with a signup, on any path: success, validation failure
 * (whose provider body echoes the address), repeated 401, timeout, quota, an
 * unsubscribed contact, a credential failure, and a store outage. The logging policy redacts `*.email`, so addresses are
 * omitted rather than masked; this proves they are never handed over at all.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { ok, err, isOk } from '@common/utils/result'

const { calls, record } = vi.hoisted(() => {
  const captured: unknown[] = []
  return {
    calls: captured,
    record: (...args: unknown[]) => {
      captured.push(args)
    },
  }
})
vi.mock('@infra/logger', () => ({
  logger: { info: record, warn: record, error: record, debug: record, fatal: record },
}))
vi.mock('@infra/sentry/capture', () => ({ captureError: record }))

import { ConstantContactError } from '@infra/providers/constant-contact/errors/constant-contact-error'
import { InMemoryMarketingConsentRepository } from '@modules/marketing/repositories/in-memory-marketing-consent.repository'
import { InMemoryMarketingQueueControlRepository } from '@modules/marketing/repositories/in-memory-marketing-queue-control.repository'
import { MarketingConsentRecorder } from './marketing-consent-recorder.service'
import { SyncMarketingSignupUseCase } from './sync-marketing-signup.service'

const LIST = '0b5f8a52-1d0e-4c55-9a3e-2f6b7d1c9e40'
const SECRETS = ['maria.secreta@example.com', 'Mariazinha', 'Souzaforte', 'access-token-XYZ', 'refresh-token-ABC']
type Deps = ConstructorParameters<typeof SyncMarketingSignupUseCase>[0]
type Reply = Awaited<ReturnType<Deps['api']['signUp']>>

async function run(
  replies: Reply[],
  tweak: (deps: Deps, consents: InMemoryMarketingConsentRepository) => void = () => {},
) {
  const consents = new InMemoryMarketingConsentRepository()
  const recorded = await new MarketingConsentRecorder(consents, LIST).record(1, {
    marketingOptIn: true,
    email: SECRETS[0],
    name: SECRETS[1],
    lastName: SECRETS[2],
  })
  if (!isOk(recorded) || !recorded.value) throw new Error('setup')

  const deps: Deps = {
    listId: LIST,
    consents,
    control: new InMemoryMarketingQueueControlRepository(),
    tokens: { getAccessToken: async () => ok(SECRETS[3]), invalidate: () => {} },
    api: {
      signUp: async () => replies.shift() ?? ok({ outcome: 'created', actionConflict: true }),
      findContact: async () => ok({ found: false }),
    },
    preflight: { verify: async () => ok(undefined) },
    ring: async () => true,
    stopping: () => false,
    now: Date.now,
    random: () => 0.5,
  }
  tweak(deps, consents)

  await new SyncMarketingSignupUseCase(deps).execute(recorded.value.publicId)
  // The row holds the person on purpose, until erased; what is checked is why it is in its state.
  return consents.items.map(({ status, lastReason, lastHttpStatus }) => ({ status, lastReason, lastHttpStatus }))
}

function assertNothingLeaked(rows: unknown) {
  const everything = JSON.stringify({ calls, rows }, (_key, value: unknown) =>
    value instanceof Error ? { ...value, message: value.message, stack: value.stack } : value,
  )
  for (const secret of SECRETS) {
    expect(everything).not.toContain(secret)
  }
}

describe('marketing signup — privacy of logs, reports and stored reasons', () => {
  beforeEach(() => {
    calls.length = 0
  })

  it('on success with an action anomaly', async () => {
    assertNothingLeaked(await run([]))
    expect(calls.length).toBeGreaterThan(0)
  })

  it('on a validation failure whose provider body echoed the address', async () => {
    const rejected = new ConstantContactError('validation_rejected', {
      httpStatus: 400,
      errorKeys: ['contacts.api.validation.error'],
    })
    assertNothingLeaked(await run([err(rejected)]))
  })

  it('on two 401s, a timeout and a quota stop', async () => {
    const unauthorized = err(new ConstantContactError('access_token_rejected', { httpStatus: 401 }))
    assertNothingLeaked(await run([unauthorized, unauthorized]))
    assertNothingLeaked(await run([err(new ConstantContactError('timeout'))]))
    assertNothingLeaked(await run([err(new ConstantContactError('quota_exceeded', { retryAfterMs: 1_000 }))]))
  })

  it('on someone who unsubscribed after opting in', async () => {
    assertNothingLeaked(
      await run([], (deps) => {
        deps.api.findContact = async () =>
          ok({ found: true, onList: true, permission: 'unsubscribed', optedOutAt: null })
      }),
    )
  })

  it('on a credential failure and on a store outage', async () => {
    assertNothingLeaked(
      await run([], (deps) => {
        deps.tokens.getAccessToken = async () => err(new ConstantContactError('invalid_grant'))
      }),
    )
    assertNothingLeaked(
      await run([], (_deps, consents) => {
        vi.spyOn(consents, 'claim').mockResolvedValue(err(new ConstantContactError('network_error')))
      }),
    )
  })
})
