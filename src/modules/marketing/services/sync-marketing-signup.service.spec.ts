import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { ok, err, isOk, Result } from '@common/utils/result'
import { logger } from '@infra/logger'
import { captureError } from '@infra/sentry/capture'
import {
  ConstantContactError,
  ConstantContactReason,
} from '@infra/providers/constant-contact/errors/constant-contact-error'
import type { ContactLookup, SignUpResult } from '@infra/providers/constant-contact/constant-contact-api-client'
import { InMemoryMarketingConsentRepository } from '@modules/marketing/repositories/in-memory-marketing-consent.repository'
import { InMemoryMarketingQueueControlRepository } from '@modules/marketing/repositories/in-memory-marketing-queue-control.repository'
import { SyncMarketingSignupDeps, SyncMarketingSignupUseCase } from './sync-marketing-signup.service'

const metrics = vi.hoisted(() => ({
  collectMetricsMarketingSignupOutcome: { inc: vi.fn() },
  collectMetricsMarketingSignupRetry: { inc: vi.fn() },
  collectMetricsMarketingQueuePause: { inc: vi.fn() },
}))
vi.mock('@infra/metrics/marketing-metrics', () => metrics)
vi.mock('@infra/sentry/capture', () => ({ captureError: vi.fn() }))

const LIST = '0b5f8a52-1d0e-4c55-9a3e-2f6b7d1c9e40'
const T0 = Date.parse('2026-12-26T12:00:00Z')
const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

type Reply<T> = Result<T, ConstantContactError>
const fails = (reason: ConstantContactReason, details = {}) => err(new ConstantContactError(reason, details))
const down = () => fails('provider_unavailable', { httpStatus: 503 })
const created: Reply<SignUpResult> = ok({ outcome: 'created', actionConflict: false })
const contact = (overrides: object = {}): Reply<ContactLookup> =>
  ok({ found: true, onList: true, permission: 'explicit', optedOutAt: null, ...overrides })

function harness() {
  let now = T0
  const clock = () => now
  const consents = new InMemoryMarketingConsentRepository(clock)
  const control = new InMemoryMarketingQueueControlRepository(clock)
  const deps = {
    listId: LIST,
    consents,
    control,
    tokens: { getAccessToken: vi.fn(async (): Promise<Reply<string>> => ok('token-1')), invalidate: vi.fn() },
    api: {
      findContact: vi.fn(async (): Promise<Reply<ContactLookup>> => ok({ found: false })),
      signUp: vi.fn(async (): Promise<Reply<SignUpResult>> => created),
    },
    preflight: { verify: vi.fn(async (): Promise<Reply<void>> => ok(undefined)) },
    ring: vi.fn(async () => true),
    stopping: vi.fn(() => false),
    now: clock,
    random: () => 0.5,
  } satisfies SyncMarketingSignupDeps
  const add = async (input: object = {}) => {
    const saved = await consents.create({
      formSubmissionId: consents.items.length + 1,
      email: `person${consents.items.length}@example.com`,
      firstName: 'Maria',
      lastName: 'Souza',
      listId: LIST,
      source: 'forms.submit-form',
      consentTextVersion: 'v1',
      ...input,
    })
    if (!isOk(saved)) throw saved.error
    return saved.value.publicId
  }
  return {
    deps,
    consents,
    control,
    add,
    useCase: new SyncMarketingSignupUseCase(deps),
    row: (id: string) => consents.items.find((item) => item.publicId === id),
    advance: (ms: number) => (now += ms),
    at: (ms: number) => new Date(now + ms),
  }
}

describe('SyncMarketingSignupUseCase', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(logger, level).mockImplementation(() => undefined)
  })

  describe('the normal path', () => {
    it('checks the list, looks the person up, signs them up and marks it succeeded', async () => {
      const h = harness()
      const id = await h.add({ email: 'maria@example.com' })

      expect(await h.useCase.execute(id)).toEqual({ kind: 'finished', status: 'SUCCEEDED' })

      expect(h.deps.preflight.verify).toHaveBeenCalledExactlyOnceWith('token-1')
      expect(h.deps.api.findContact).toHaveBeenCalledExactlyOnceWith('token-1', 'maria@example.com', LIST)
      expect(h.deps.api.signUp).toHaveBeenCalledExactlyOnceWith('token-1', {
        email: 'maria@example.com',
        firstName: 'Maria',
        lastName: 'Souza',
        listId: LIST,
      })
      expect(h.row(id)).toMatchObject({ status: 'SUCCEEDED', attempts: 1, lastReason: 'created', lastHttpStatus: 201 })
      expect(metrics.collectMetricsMarketingSignupOutcome.inc).toHaveBeenCalledExactlyOnceWith({
        outcome: 'succeeded',
        reason: 'created',
      })
      expect(captureError).not.toHaveBeenCalled()
    })

    it('records an updated contact, warning if the answer contradicts itself', async () => {
      const h = harness()
      const id = await h.add()
      h.deps.api.signUp.mockResolvedValueOnce(ok({ outcome: 'updated', actionConflict: true }))

      await h.useCase.execute(id)

      expect(h.row(id)).toMatchObject({ lastReason: 'updated', lastHttpStatus: 200 })
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        { signupId: id, outcome: 'updated' },
        'Constant Contact: action diverge do status',
      )
    })

    it('leaves out names it does not have', async () => {
      const h = harness()
      await h.useCase.execute(await h.add({ email: 'maria@example.com', firstName: undefined, lastName: undefined }))

      expect(h.deps.api.signUp).toHaveBeenCalledWith('token-1', { email: 'maria@example.com', listId: LIST })
    })

    it('does nothing for a signup already finished, or one that no longer exists', async () => {
      const h = harness()
      const id = await h.add()
      await h.useCase.execute(id)

      expect(await h.useCase.execute(id)).toEqual({ kind: 'nothing_to_do' })
      expect(await h.useCase.execute('unknown')).toEqual({ kind: 'nothing_to_do' })
      expect(h.deps.api.signUp).toHaveBeenCalledTimes(1)
    })

    it('delivers once when two workers are told about the same signup', async () => {
      const h = harness()
      const id = await h.add()

      const results = await Promise.all([h.useCase.execute(id), h.useCase.execute(id)])

      expect(results.map((result) => result.kind).sort()).toEqual(['finished', 'waiting'])
      expect(h.deps.api.signUp).toHaveBeenCalledTimes(1)
    })

    it('asks to be called back when a signup is not due yet', async () => {
      const h = harness()
      const id = await h.add()
      h.deps.api.findContact.mockResolvedValueOnce(down())
      await h.useCase.execute(id)
      h.deps.ring.mockClear()

      expect(await h.useCase.execute(id)).toEqual({ kind: 'waiting' })
      // A second late: the exact due time could be this very job's id, which BullMQ would drop.
      expect(h.deps.ring).toHaveBeenCalledExactlyOnceWith({ publicId: id, nextAttemptAt: h.at(31 * SECOND) })
    })
  })

  describe('the safety rule', () => {
    it.each([
      ['already on the list', contact(), 'SUCCEEDED', 'already_on_list'],
      [
        'unsubscribed after opting in',
        contact({ permission: 'unsubscribed', optedOutAt: new Date(T0 + HOUR) }),
        'SUPERSEDED',
        'unsubscribed_after_opt_in',
      ],
    ])('sends nothing for someone %s', async (_label, found, status, reason) => {
      const h = harness()
      const id = await h.add()
      h.deps.api.findContact.mockResolvedValueOnce(found)

      expect(await h.useCase.execute(id)).toEqual({ kind: 'finished', status })

      expect(h.deps.api.signUp).not.toHaveBeenCalled()
      expect(h.row(id)).toMatchObject({ status, lastReason: reason, lastHttpStatus: null })
    })

    it('signs up someone whose unsubscribe is older than this opt-in', async () => {
      const h = harness()
      const id = await h.add()
      h.deps.api.findContact.mockResolvedValueOnce(
        contact({ permission: 'unsubscribed', optedOutAt: new Date(T0 - HOUR) }),
      )

      await h.useCase.execute(id)

      expect(h.deps.api.signUp).toHaveBeenCalledTimes(1)
    })

    it('looks again before every retry: an unsubscribe in between is respected', async () => {
      const h = harness()
      const id = await h.add()
      h.deps.api.signUp.mockResolvedValueOnce(fails('timeout'))
      await h.useCase.execute(id)
      h.advance(MINUTE)
      h.deps.api.findContact.mockResolvedValueOnce(
        contact({ permission: 'unsubscribed', optedOutAt: new Date(T0 + 20 * SECOND) }),
      )

      expect(await h.useCase.execute(id)).toEqual({ kind: 'finished', status: 'SUPERSEDED' })
      expect(h.deps.api.signUp).toHaveBeenCalledTimes(1)
    })

    it('does not sign up twice when the lost answer was in fact a success', async () => {
      const h = harness()
      const id = await h.add()
      h.deps.api.signUp.mockResolvedValueOnce(fails('timeout'))
      await h.useCase.execute(id)
      h.advance(MINUTE)
      h.deps.api.findContact.mockResolvedValueOnce(contact())

      expect(await h.useCase.execute(id)).toEqual({ kind: 'finished', status: 'SUCCEEDED' })
      expect(h.deps.api.signUp).toHaveBeenCalledTimes(1)
    })
  })

  describe('when Constant Contact fails', () => {
    it('goes back to waiting and is rung again when due', async () => {
      const h = harness()
      const id = await h.add()
      h.deps.api.signUp.mockResolvedValueOnce(down())

      expect(await h.useCase.execute(id)).toEqual({ kind: 'waiting' })

      expect(h.row(id)).toMatchObject({
        status: 'PENDING',
        attempts: 1,
        nextAttemptAt: h.at(30 * SECOND),
        lastReason: 'provider_unavailable',
        lastHttpStatus: 503,
      })
      expect(h.deps.ring).toHaveBeenCalledExactlyOnceWith({ publicId: id, nextAttemptAt: h.at(30 * SECOND) })
      expect(metrics.collectMetricsMarketingSignupRetry.inc).toHaveBeenCalledWith({ reason: 'provider_unavailable' })
    })

    it('waits longer after each try', async () => {
      const h = harness()
      const id = await h.add()
      h.deps.api.findContact.mockResolvedValue(down())
      const waits: number[] = []
      for (let i = 0; i < 4; i++) {
        await h.useCase.execute(id)
        waits.push((h.row(id)?.nextAttemptAt.getTime() ?? 0) - h.at(0).getTime())
        h.advance(waits[i])
      }

      expect(waits).toEqual([30 * SECOND, 2 * MINUTE, 8 * MINUTE, 32 * MINUTE])
    })

    it('gives up on the 18th failed try and reports it', async () => {
      const h = harness()
      const id = await h.add()
      h.deps.api.findContact.mockResolvedValue(down())
      Object.assign(h.row(id) ?? {}, { attempts: 17 })

      expect(await h.useCase.execute(id)).toEqual({ kind: 'finished', status: 'DEAD' })

      expect(h.row(id)).toMatchObject({ attempts: 18, lastReason: 'tries_exhausted', lastHttpStatus: 503 })
      expect(captureError).toHaveBeenCalledExactlyOnceWith(new Error('Inscrição de marketing desistiu'), {
        signupId: id,
        reason: 'tries_exhausted',
      })
      expect(metrics.collectMetricsMarketingSignupOutcome.inc).toHaveBeenCalledWith({
        outcome: 'dead',
        reason: 'tries_exhausted',
      })
    })

    it('gives up at once on an address Constant Contact refuses', async () => {
      const h = harness()
      const id = await h.add()
      h.deps.api.signUp.mockResolvedValueOnce(fails('validation_rejected', { httpStatus: 400 }))

      expect(await h.useCase.execute(id)).toEqual({ kind: 'finished', status: 'DEAD' })
      expect(h.row(id)).toMatchObject({ attempts: 1, lastReason: 'validation_rejected', lastHttpStatus: 400 })
    })

    it('rests the whole queue after 5 failures in a row, then tests with one signup', async () => {
      const h = harness()
      const ids = [await h.add(), await h.add(), await h.add(), await h.add(), await h.add(), await h.add()]
      h.deps.api.findContact.mockResolvedValue(down())
      const kinds = []
      for (const id of ids) kinds.push(await h.useCase.execute(id))

      expect(kinds.slice(0, 4)).toEqual(Array(4).fill({ kind: 'waiting' }))
      expect(kinds[4]).toEqual({ kind: 'paused', remainingMs: MINUTE })
      expect(kinds[5]).toEqual({ kind: 'paused', remainingMs: MINUTE })
      expect(h.row(ids[5])).toMatchObject({ status: 'PENDING', attempts: 0 })
      expect(h.deps.api.findContact).toHaveBeenCalledTimes(5)
      expect(metrics.collectMetricsMarketingQueuePause.inc).toHaveBeenCalledExactlyOnceWith({ reason: 'outage' })

      h.advance(MINUTE)
      expect(await h.useCase.execute(ids[5])).toEqual({ kind: 'paused', remainingMs: 2 * MINUTE })
    })

    it.each([
      ['a success', created],
      ['a clear refusal', fails('validation_rejected', { httpStatus: 400 })],
    ])('starts counting failures again after %s', async (_label, reply) => {
      const h = harness()
      const [first, second] = [await h.add(), await h.add()]
      for (let i = 0; i < 4; i++) await h.control.recordFailure()
      h.deps.api.signUp.mockResolvedValueOnce(reply)
      await h.useCase.execute(first)
      h.deps.api.findContact.mockResolvedValueOnce(down())

      expect(await h.useCase.execute(second)).toEqual({ kind: 'waiting' })
    })
  })

  describe('problems that affect everyone', () => {
    it.each([
      ['throttled', { retryAfterMs: 7 * SECOND }, 7 * SECOND, 'warn'],
      ['quota_exceeded', { retryAfterMs: 5 * HOUR }, 5 * HOUR, 'warn'],
      ['target_not_found', {}, HOUR, 'error'],
    ] as const)('pause the queue on %s without spending a try', async (reason, details, pauseMs, level) => {
      const h = harness()
      const [first, second] = [await h.add(), await h.add()]
      h.deps.api.findContact.mockResolvedValueOnce(fails(reason, details))

      expect(await h.useCase.execute(first)).toEqual({ kind: 'paused', remainingMs: pauseMs })

      expect(h.row(first)).toMatchObject({ status: 'PENDING', attempts: 0, nextAttemptAt: h.at(pauseMs) })
      expect(metrics.collectMetricsMarketingQueuePause.inc).toHaveBeenCalledExactlyOnceWith({ reason })
      expect(logger[level]).toHaveBeenCalledWith({ reason, pauseMs }, expect.stringContaining('pausada'))
      expect(await h.useCase.execute(second)).toEqual({ kind: 'paused', remainingMs: pauseMs })
      expect(h.deps.api.findContact).toHaveBeenCalledTimes(1)
    })

    it('stop before anything is sent when the credentials are refused', async () => {
      const h = harness()
      const id = await h.add()
      h.deps.tokens.getAccessToken.mockResolvedValueOnce(fails('invalid_grant'))

      expect(await h.useCase.execute(id)).toEqual({ kind: 'paused', remainingMs: HOUR })
      expect(h.deps.preflight.verify).not.toHaveBeenCalled()
      expect(h.row(id)).toMatchObject({ attempts: 0 })
    })

    it('stop before any person is looked up when the list is not the right one', async () => {
      const h = harness()
      h.deps.preflight.verify.mockResolvedValueOnce(fails('target_mismatch'))

      expect(await h.useCase.execute(await h.add())).toMatchObject({ kind: 'paused' })
      expect(h.deps.api.findContact).not.toHaveBeenCalled()
    })

    it('ask to be called back when the pause ends, or not at all when paused by hand', async () => {
      const h = harness()
      const id = await h.add()
      await h.control.pauseFor(10 * MINUTE, 'throttled')
      expect(await h.useCase.execute(id)).toEqual({ kind: 'paused', remainingMs: 10 * MINUTE })
      expect(h.deps.ring).toHaveBeenCalledExactlyOnceWith({ publicId: id, nextAttemptAt: h.at(10 * MINUTE) })

      h.deps.ring.mockClear()
      await h.control.pauseByHand()
      expect(await h.useCase.execute(id)).toEqual({ kind: 'paused', remainingMs: null })
      expect(h.deps.ring).not.toHaveBeenCalled()
    })
  })

  describe('a refused access token (401)', () => {
    const refused = () => fails('access_token_rejected', { httpStatus: 401 })

    it.each(['findContact', 'signUp'] as const)('is renewed and %s repeated once', async (call) => {
      const h = harness()
      const id = await h.add()
      if (call === 'signUp') h.deps.api.signUp.mockResolvedValueOnce(refused())
      else h.deps.api.findContact.mockResolvedValueOnce(refused())

      expect(await h.useCase.execute(id)).toEqual({ kind: 'finished', status: 'SUCCEEDED' })
      expect(h.deps.tokens.invalidate).toHaveBeenCalledExactlyOnceWith('token-1')
      expect(h.deps.api[call]).toHaveBeenCalledTimes(2)
    })

    it('refused twice pauses the queue for an operator', async () => {
      const h = harness()
      const id = await h.add()
      h.deps.api.signUp.mockResolvedValue(refused())

      expect(await h.useCase.execute(id)).toEqual({ kind: 'paused', remainingMs: HOUR })
      expect(h.deps.api.signUp).toHaveBeenCalledTimes(2)
      expect(h.row(id)).toMatchObject({ attempts: 0, lastReason: 'unauthorized', lastHttpStatus: 401 })
      expect(logger.error).toHaveBeenCalledTimes(1)
    })

    it('leaves the signup waiting when the renewal itself fails', async () => {
      const h = harness()
      const id = await h.add()
      h.deps.api.signUp.mockResolvedValueOnce(refused())
      h.deps.tokens.getAccessToken
        .mockResolvedValueOnce(ok('a'))
        .mockResolvedValueOnce(ok('a'))
        .mockResolvedValueOnce(ok('a'))
        .mockResolvedValueOnce(fails('refresh_in_progress'))

      expect(await h.useCase.execute(id)).toEqual({ kind: 'waiting' })
      expect(h.row(id)).toMatchObject({ attempts: 0, nextAttemptAt: h.at(5 * SECOND) })
      expect(h.deps.api.signUp).toHaveBeenCalledTimes(1)
    })
  })

  describe('when the worker itself is in trouble', () => {
    it('puts the signup straight back when shutting down', async () => {
      const h = harness()
      const id = await h.add()
      h.deps.stopping.mockReturnValueOnce(false).mockReturnValue(true)

      expect(await h.useCase.execute(id)).toEqual({ kind: 'waiting' })
      expect(h.row(id)).toMatchObject({ status: 'PENDING', attempts: 0, nextAttemptAt: h.at(0) })
      expect(h.deps.api.signUp).not.toHaveBeenCalled()
    })

    it.each([
      [89_999, 1],
      [90_000, 0],
    ])('never starts a signup call %i ms into the try or later than its limit', async (elapsed, calls) => {
      const h = harness()
      const id = await h.add()
      h.deps.api.findContact.mockImplementationOnce(async () => {
        h.advance(elapsed)
        return ok({ found: false })
      })

      await h.useCase.execute(id)

      expect(h.deps.api.signUp).toHaveBeenCalledTimes(calls)
      if (calls === 0) expect(h.row(id)).toMatchObject({ status: 'PENDING', attempts: 1, lastReason: 'timeout' })
    })

    it('gives up, sending nothing, on a signup that crashed its worker 18 times', async () => {
      const h = harness()
      const id = await h.add()
      Object.assign(h.row(id) ?? {}, { attempts: 18 })

      expect(await h.useCase.execute(id)).toEqual({ kind: 'finished', status: 'DEAD' })
      expect(h.row(id)).toMatchObject({ lastReason: 'worker_crashed' })
      expect(h.deps.tokens.getAccessToken).not.toHaveBeenCalled()
    })

    it.each(['finish', 'release'] as const)('says nothing when it lost its loan (%s)', async (method) => {
      const h = harness()
      const id = await h.add()
      if (method === 'release') h.deps.api.signUp.mockResolvedValueOnce(down())
      vi.spyOn(h.consents, method).mockResolvedValueOnce(ok(method === 'finish' ? false : null) as never)

      expect(await h.useCase.execute(id)).toEqual({ kind: 'nothing_to_do' })
      expect(metrics.collectMetricsMarketingSignupOutcome.inc).not.toHaveBeenCalled()
      expect(metrics.collectMetricsMarketingSignupRetry.inc).not.toHaveBeenCalled()
      expect(h.deps.ring).not.toHaveBeenCalled()
    })

    it.each([
      ['reading the pause', 'control', 'gate'],
      ['borrowing', 'consents', 'claim'],
      ['finishing', 'consents', 'finish'],
      ['putting back', 'consents', 'release'],
    ] as const)('reports a database failure while %s', async (_label, store, method) => {
      const h = harness()
      const id = await h.add()
      if (method === 'release') h.deps.api.signUp.mockResolvedValueOnce(down())
      const failure = new ConstantContactError('timeout')
      const broken = vi.spyOn(h[store], method as never) as unknown as Mock
      broken.mockResolvedValueOnce(err(failure))

      expect(await h.useCase.execute(id)).toEqual({ kind: 'store_error' })
      expect(captureError).toHaveBeenCalledExactlyOnceWith(failure, { signupId: id })
      expect(logger.error).toHaveBeenCalledWith({ signupId: id, error: failure }, expect.any(String))
    })

    it('still retries when the failure count cannot be saved', async () => {
      const h = harness()
      const id = await h.add()
      h.deps.api.signUp.mockResolvedValueOnce(down())
      vi.spyOn(h.control, 'recordFailure').mockResolvedValueOnce(err(new ConstantContactError('timeout')))

      expect(await h.useCase.execute(id)).toEqual({ kind: 'waiting' })
    })
  })

  describe('signups that must not be sent', () => {
    it.each([
      ['another list than the one agreed to', { listId: 'other-list' }, 'list_changed'],
      ['an address longer than Constant Contact accepts', { email: `${'a'.repeat(39)}@example.com` }, 'email_too_long'],
    ])('gives up on %s without asking Constant Contact', async (_label, input, reason) => {
      const h = harness()
      const id = await h.add(input)

      expect(await h.useCase.execute(id)).toEqual({ kind: 'finished', status: 'DEAD' })
      expect(h.row(id)).toMatchObject({ lastReason: reason })
      expect(h.deps.tokens.getAccessToken).not.toHaveBeenCalled()
    })
  })
})
