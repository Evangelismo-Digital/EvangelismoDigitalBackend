import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { ok, err, isOk, Result } from '@common/utils/result'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { logger } from '@infra/logger'
import { captureError } from '@infra/sentry/capture'
import {
  ConstantContactError,
  ConstantContactReason,
} from '@infra/providers/constant-contact/errors/constant-contact-error'
import { InMemoryMarketingConsentRepository } from '@modules/marketing/repositories/in-memory-marketing-consent.repository'
import { InMemoryMarketingQueueControlRepository } from '@modules/marketing/repositories/in-memory-marketing-queue-control.repository'
import { eraseFinishedSignups, KeepMarketingQueueMoving } from './keep-marketing-queue-moving.service'
import { pauseMarketingQueue } from './pause-marketing-queue'

const pauses = vi.hoisted(() => ({ inc: vi.fn() }))
vi.mock('@infra/metrics/marketing-metrics', () => ({ collectMetricsMarketingQueuePause: pauses }))
vi.mock('@infra/sentry/capture', () => ({ captureError: vi.fn() }))

const T0 = Date.parse('2026-12-26T12:00:00Z')
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

function harness() {
  let now = T0
  const consents = new InMemoryMarketingConsentRepository(() => now)
  const control = new InMemoryMarketingQueueControlRepository(() => now)
  const deps = {
    consents,
    control,
    tokens: { renewAhead: vi.fn(async (): Promise<Result<void, ConstantContactError>> => ok(undefined)) },
    queue: {
      applyLimits: vi.fn(async () => {}),
      countWaiting: vi.fn(async () => 0),
      ring: vi.fn(async (_signup: { publicId: string }) => true),
    },
  }
  const add = async (count = 1) => {
    for (let i = 0; i < count; i++) {
      const n = consents.items.length + 1
      await consents.create({
        formSubmissionId: n,
        email: `p${n}@example.com`,
        listId: 'list',
        source: 'forms.submit-form',
        consentTextVersion: 'v1',
      })
    }
  }
  return {
    deps,
    consents,
    control,
    add,
    moving: new KeepMarketingQueueMoving(deps),
    advance: (ms: number) => (now += ms),
    rung: () => deps.queue.ring.mock.calls.map(([signup]) => signup.publicId),
  }
}

describe('KeepMarketingQueueMoving', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    for (const level of ['warn', 'error'] as const) vi.spyOn(logger, level).mockImplementation(() => undefined)
  })

  describe('the 5-minute sweep', () => {
    it('puts the shared limits back and rings for every signup that is due', async () => {
      const h = harness()
      await h.add(2)

      await h.moving.sweep()

      expect(h.deps.queue.applyLimits).toHaveBeenCalledTimes(1)
      expect(h.rung()).toEqual(h.consents.items.map((item) => item.publicId))
    })

    it('finds a signup whose worker died, once its loan ends', async () => {
      const h = harness()
      await h.add()
      await h.consents.claim(h.consents.items[0].publicId, [0])

      await h.moving.sweep()
      expect(h.rung()).toEqual([])

      h.advance(2 * 60 * 1000 + 1)
      await h.moving.sweep()
      expect(h.rung()).toHaveLength(1)
    })

    it.each([
      ['an automatic pause', (c: InMemoryMarketingQueueControlRepository) => c.pauseFor(HOUR, 'throttled')],
      ['a pause by hand', (c: InMemoryMarketingQueueControlRepository) => c.pauseByHand()],
    ])('rings for nobody during %s, but still renews the tokens', async (_label, pause) => {
      const h = harness()
      await h.add()
      await pause(h.control)

      await h.moving.sweep()

      expect(h.deps.queue.ring).not.toHaveBeenCalled()
      expect(h.deps.tokens.renewAhead).toHaveBeenCalledTimes(1)
    })
  })

  describe('a backlog', () => {
    it.each([
      [0, 200],
      [150, 50],
      [199, 1],
      [200, 0],
      [999, 0],
    ])('with %i jobs already waiting, adds at most %i', async (waiting, added) => {
      const h = harness()
      await h.add(210)
      h.deps.queue.countWaiting.mockResolvedValueOnce(waiting)

      await h.moving.ringDue()

      expect(h.deps.queue.ring).toHaveBeenCalledTimes(added)
    })

    it('stops at the first ring Redis does not take, instead of timing out 200 times', async () => {
      const h = harness()
      await h.add(5)
      h.deps.queue.ring.mockResolvedValueOnce(true).mockResolvedValueOnce(false)

      await h.moving.ringDue()

      expect(h.deps.queue.ring).toHaveBeenCalledTimes(2)
    })
  })

  describe('renewing the tokens', () => {
    const failWith = (reason: ConstantContactReason) => err(new ConstantContactError(reason))

    it('pauses the queue for an operator when the refresh token is refused, and does not keep asking', async () => {
      const h = harness()
      await h.add()
      h.deps.tokens.renewAhead.mockResolvedValueOnce(failWith('invalid_grant'))

      await h.moving.sweep()

      expect(await h.control.gate()).toEqual(ok({ open: false, reason: 'invalid_grant', remainingMs: HOUR }))
      expect(pauses.inc).toHaveBeenCalledExactlyOnceWith({ reason: 'invalid_grant' })
      expect(h.deps.queue.ring).not.toHaveBeenCalled()

      await h.moving.sweep()
      expect(h.deps.tokens.renewAhead).toHaveBeenCalledTimes(1)
      h.advance(HOUR)
      await h.moving.sweep()
      expect(h.deps.tokens.renewAhead).toHaveBeenCalledTimes(2)
    })

    it.each(['provider_unavailable', 'refresh_in_progress'] as const)(
      'leaves %s to the next sweep and keeps delivering',
      async (reason) => {
        const h = harness()
        await h.add()
        h.deps.tokens.renewAhead.mockResolvedValueOnce(failWith(reason))

        await h.moving.sweep()

        expect(h.deps.queue.ring).toHaveBeenCalledTimes(1)
        expect(pauses.inc).not.toHaveBeenCalled()
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith({ reason }, expect.stringContaining('próxima varredura'))
      },
    )
  })

  it.each([
    ['control', 'gate'],
    ['consents', 'findDue'],
  ] as const)('lets a database failure (%s.%s) reach the maintenance job, which retries', async (store, method) => {
    const h = harness()
    const failure = new DatabaseQueryError()
    const broken = vi.spyOn(h[store], method as never) as unknown as Mock
    broken.mockResolvedValueOnce(err(failure))

    await expect(h.moving.ringDue()).rejects.toBe(failure)
  })
})

describe('eraseFinishedSignups', () => {
  it.each([
    ['SUCCEEDED', DAY],
    ['SUPERSEDED', DAY],
    ['DEAD', 30 * DAY],
  ] as const)('keeps a %s signup for %i ms, then erases it', async (status, keep) => {
    const h = harness()
    await h.add()
    const claimed = await h.consents.claim(h.consents.items[0].publicId, [0])
    if (!isOk(claimed) || !claimed.value.claimed) throw new Error('setup')
    await h.consents.finish(claimed.value.signup, { status, reason: 'x', httpStatus: null })

    h.advance(keep - 1)
    await eraseFinishedSignups(h.consents)
    expect(h.consents.items).toHaveLength(1)

    h.advance(2)
    await eraseFinishedSignups(h.consents)
    expect(h.consents.items).toHaveLength(0)
  })

  it('goes on until a batch comes back short', async () => {
    const h = harness()
    const erase = vi
      .spyOn(h.consents, 'eraseFinished')
      .mockResolvedValueOnce(ok(1_000))
      .mockResolvedValueOnce(ok(1_000))
      .mockResolvedValueOnce(ok(999))

    await eraseFinishedSignups(h.consents)

    expect(erase).toHaveBeenCalledTimes(3)
  })

  it('lets a database failure reach the maintenance job', async () => {
    const h = harness()
    const failure = new DatabaseQueryError()
    vi.spyOn(h.consents, 'eraseFinished').mockResolvedValueOnce(err(failure))

    await expect(eraseFinishedSignups(h.consents)).rejects.toBe(failure)
  })
})

describe('pauseMarketingQueue', () => {
  it('reports a pause it could not save', async () => {
    const h = harness()
    const failure = new DatabaseQueryError()
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    vi.spyOn(h.control, 'pauseFor').mockResolvedValueOnce(err(failure))

    await pauseMarketingQueue(h.control, 'outage', 1_000)

    expect(captureError).toHaveBeenCalledExactlyOnceWith(failure, { reason: 'outage' })
  })
})
