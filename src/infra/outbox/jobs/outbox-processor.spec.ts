import { beforeEach, describe, expect, it, vi } from 'vitest'

const { add, captureError } = vi.hoisted(() => {
  process.env.METRICS_ENABLED = 'true'
  return { add: vi.fn(), captureError: vi.fn() }
})
vi.mock('@infra/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@infra/sentry/capture', () => ({ captureError }))
vi.mock('@infra/mail/queue/mail-queue', () => ({ getMailQueue: () => ({ add }) }))

import { getRegistry } from '@infra/metrics'
import type { IOutboxDispatchStrategy } from '@infra/outbox/interfaces/outbox-dispatch-strategy.interface'
import { InMemoryOutboxRepository } from '@infra/outbox/repositories/in-memory-outbox.repository'
import { type IOutboxEvent, IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { err, ok } from '@common/utils/result'
import { InvalidFormPayloadError } from '@modules/forms/errors/invalid-form-payload-error'
import { anOutboxEvent } from '../../../testing/an-outbox-event'
import { metricValue } from '../../../testing/metric-value'
import { OutboxDispatchStrategyRegistry } from './outbox-dispatch-strategy-registry'
import { OutboxProcessor } from './outbox-processor'

const NOW = new Date('2026-12-31T12:00:00.000Z')
const { publicId: PUBLIC_ID, type: TYPE } = anOutboxEvent()
const email = { to: 'a@example.com', channel: 'brevo', subject: 's', message: 'm', html: 'h' } as const
const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1_000)

const buildDispatch = vi.fn<IOutboxDispatchStrategy['buildDispatch']>()
let outbox: InMemoryOutboxRepository
let processor: OutboxProcessor

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ now: NOW })
  getRegistry()?.resetMetrics()
  add.mockResolvedValue({})
  buildDispatch.mockResolvedValue(ok({ email }))
  outbox = new InMemoryOutboxRepository()
  processor = new OutboxProcessor(outbox, new OutboxDispatchStrategyRegistry([[TYPE, { buildDispatch }]]))
  return () => {
    vi.useRealTimers()
  }
})

/** Stores the event and answers what a caller would have read. */
function stored(overrides: Partial<IOutboxEvent> = {}): IOutboxEvent {
  const event = anOutboxEvent(overrides)
  outbox.items = [event]
  return { ...event }
}
const event = () => outbox.items.at(0)

describe('an event that is due', () => {
  it('becomes one job of the mail queue, tied to this claim', async () => {
    const expiresAt = at(60)
    buildDispatch.mockResolvedValue(ok({ email, jobOptions: { attempts: 7 } }))

    expect(await processor.processEvent(stored({ attempts: 1, dispatchVersion: 4, expiresAt }))).toBe('dispatched')

    expect(add).toHaveBeenCalledExactlyOnceWith(
      'outbox-dispatch',
      { publicId: PUBLIC_ID, dispatchVersion: 5, attemptNumber: 2, email, expiresAt: expiresAt.toISOString() },
      { jobId: PUBLIC_ID, attempts: 7 },
    )
    expect(event()).toMatchObject({ status: 'SENDING', dispatchVersion: 5, attempts: 2, sendingAt: NOW })
    expect(await metricValue('outbox_events_dispatched_total')).toBe(1)
    expect(await metricValue('outbox_events_claimed_total', { outcome: 'claimed' })).toBe(1)
    expect(await metricValue('outbox_events_stuck_sending_events_recovered_total')).toBe(0)
  })

  it('goes only once, however many processes try', async () => {
    const seen = stored()

    const outcomes = await Promise.all([1, 2, 3].map(() => processor.processEvent(seen)))

    expect(outcomes.sort()).toEqual(['contention', 'contention', 'dispatched'])
    expect(add).toHaveBeenCalledOnce()
    expect(await metricValue('outbox_events_claimed_total', { outcome: 'contention' })).toBe(2)
  })

  it('is taken over when stuck since the limit, and not a moment before', async () => {
    const seen = stored({ status: IOutboxEventStatus.SENDING, sendingAt: at(-300) })

    expect(await processor.processEvent(seen, at(-301))).toBe('contention')
    expect(await processor.processEvent(seen, at(-300))).toBe('dispatched')
    expect(await metricValue('outbox_events_stuck_sending_events_recovered_total')).toBe(1)
  })
})

describe('an event that must not go now', () => {
  it('waits when its next attempt is still ahead', async () => {
    expect(await processor.processEvent(stored({ nextAttemptAt: at(1) }))).toBe('deferred')
    expect(await processor.processEvent(stored({ nextAttemptAt: NOW }))).toBe('dispatched')
  })

  it('is erased, and counted, once it expired', async () => {
    expect(await processor.processEvent(stored({ expiresAt: NOW }))).toBe('expired')

    expect(outbox.items).toHaveLength(0)
    expect(add).not.toHaveBeenCalled()
    expect(await metricValue('outbox_events_expired_total', { reason: 'too_late' })).toBe(1)
  })

  it.each([
    ['waiting', { status: IOutboxEventStatus.PENDING }],
    ['being sent', { status: IOutboxEventStatus.SENDING, sendingAt: at(-900) }],
  ])('fails for good after five cycles, even if it was %s', async (_state, state) => {
    const seen = stored({ ...state, attempts: 5, dispatchVersion: 5 })

    expect(await processor.processEvent(seen, at(-300))).toBe('terminal')

    expect(event()).toMatchObject({ status: 'FAILED', lastErrorCode: 'TRANSIENT_EXHAUSTED', failedAt: NOW })
    expect(add).not.toHaveBeenCalled()
    expect(captureError).toHaveBeenCalledOnce()
    expect(await metricValue('outbox_events_marked_as_terminal_fail_total', { reason: 'TRANSIENT_EXHAUSTED' })).toBe(1)
  })
})

describe('an event that cannot become an e-mail', () => {
  it('fails for good at once when its payload is wrong: it will never be right', async () => {
    const reason = new InvalidFormPayloadError('form.email')
    buildDispatch.mockResolvedValue(err(reason))

    expect(await processor.processEvent(stored())).toBe('terminal')

    expect(event()).toMatchObject({ status: 'FAILED', lastErrorCode: 'PAYLOAD_INVALID', attempts: 1 })
    expect(captureError).toHaveBeenCalledExactlyOnceWith(reason, { publicId: PUBLIC_ID, reason: 'PAYLOAD_INVALID' })
  })

  it('waits when this version does not know its type: a newer worker may', async () => {
    expect(await processor.processEvent(stored({ type: 'FromTheFuture' }))).toBe('reverted')

    expect(event()).toMatchObject({ status: 'PENDING', lastErrorCode: 'UNKNOWN_EVENT_TYPE', attempts: 1 })
    expect(event()?.nextAttemptAt?.getTime()).toBeGreaterThan(NOW.getTime())
  })
})

describe('when the queue does not take the job', () => {
  it('puts the event back to wait', async () => {
    add.mockRejectedValue(new Error('Redis is down'))

    expect(await processor.processEvent(stored())).toBe('reverted')

    expect(event()).toMatchObject({ status: 'PENDING', lastErrorCode: 'ENQUEUE_FAILED', attempts: 1 })
    expect(await metricValue('outbox_events_reverted_total')).toBe(1)
    expect(await metricValue('outbox_events_dispatched_total')).toBe(0)
  })

  it('does the same when Redis simply never answers', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort())
    add.mockReturnValue(new Promise(() => undefined))

    expect(await processor.processEvent(stored())).toBe('reverted')

    expect(AbortSignal.timeout).toHaveBeenCalledExactlyOnceWith(2_000)
    expect(event()?.status).toBe('PENDING')
  })

  it('fails the event after the last cycle', async () => {
    add.mockRejectedValue(new Error('Redis is down'))

    await processor.processEvent(stored({ attempts: 4 }))

    expect(event()).toMatchObject({ status: 'FAILED', lastErrorCode: 'TRANSIENT_EXHAUSTED' })
  })
})

describe('when the database does not answer', () => {
  it.each([
    ['delete', { expiresAt: NOW }],
    ['markTerminalFailed', { attempts: 5 }],
    ['claim', {}],
  ] as const)('throws on %s, so nobody takes it for work done', async (operation, fields) => {
    const seen = stored(fields)
    outbox.shouldFailOn[operation] = true

    await expect(processor.processEvent(seen)).rejects.toThrow(`Falha injetada em ${operation}`)

    expect(add).not.toHaveBeenCalled()
    expect(await metricValue('outbox_events_expired_total', { reason: 'too_late' })).toBe(0)
    expect(await metricValue('outbox_events_claimed_total', { outcome: 'contention' })).toBe(0)
  })

  it('counts an event left in SENDING with no job', async () => {
    add.mockRejectedValue(new Error('Redis is down'))
    outbox.shouldFailOn.revertSendingToPending = true

    await expect(processor.processEvent(stored())).rejects.toThrow('Falha injetada em revertSendingToPending')

    expect(event()?.status).toBe('SENDING')
    expect(await metricValue('outbox_events_revert_failed_total')).toBe(1)
    expect(await metricValue('outbox_events_reverted_total')).toBe(0)
  })
})

describe('asked for by id', () => {
  it('dispatches it when it is waiting', async () => {
    stored()

    expect(await processor.processByPublicId(PUBLIC_ID)).toBe('dispatched')
  })

  it.each([
    ['is gone', () => (outbox.items = [])],
    ['is being sent', () => (outbox.items[0].status = IOutboxEventStatus.SENDING)],
    ['failed for good', () => (outbox.items[0].status = IOutboxEventStatus.FAILED)],
  ])('does nothing when it %s', async (_case, change) => {
    stored()
    change()

    expect(await processor.processByPublicId(PUBLIC_ID)).toBe('not_found')
    expect(add).not.toHaveBeenCalled()
  })

  it('throws when it cannot be read', async () => {
    outbox.shouldFailOn.findByPublicId = true

    await expect(processor.processByPublicId(PUBLIC_ID)).rejects.toThrow('Falha injetada em findByPublicId')
  })
})
