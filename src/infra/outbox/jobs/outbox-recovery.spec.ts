import { beforeEach, describe, expect, it, vi } from 'vitest'

const { logger } = vi.hoisted(() => {
  process.env.METRICS_ENABLED = 'true'
  return { logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }
})
vi.mock('@infra/logger', () => ({ logger }))
vi.mock('@infra/mail/queue/mail-queue', () => ({ getMailQueue: vi.fn() }))

import { InMemoryMailChannelControlRepository } from '@infra/mail/repositories/in-memory-mail-channel-control.repository'
import { getRegistry } from '@infra/metrics'
import { InMemoryOutboxRepository } from '@infra/outbox/repositories/in-memory-outbox.repository'
import { type IOutboxEvent, IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { err } from '@common/utils/result'
import { anOutboxEvent } from '../../../testing/an-outbox-event'
import { metricValue } from '../../../testing/metric-value'
import type { OutboxProcessOutcome } from './outbox-processor'
import { OutboxRecoveryService } from './outbox-recovery'
import { computeRecoveryBudget } from './outbox-recovery-backpressure'
import type { RecoveryCursorKey } from './outbox-recovery-candidates'

const NOW = new Date('2026-12-31T12:00:00.000Z')
const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1_000)
const VISITOR = 'FormVisitorEmailRequested'
const STAFF = 'FormStaffEmailRequested'
const CALM = { waitingCount: 0, oldestReadyAgeMs: 0, isPaused: false }

let outbox: InMemoryOutboxRepository
let channels: InMemoryMailChannelControlRepository
let clock: number
let cursors: Map<RecoveryCursorKey, number>
const processEvent = vi.fn<(event: IOutboxEvent, stuckBefore?: Date) => Promise<OutboxProcessOutcome>>()
const inspector = {
  inspectMailQueue: vi.fn(async () => CALM),
  hasLiveJob: vi.fn(async (_id: string) => false),
  getSendStatus: vi.fn(async (_id: string): Promise<'completed' | 'processing' | 'none'> => 'none'),
}
const pacing = { tryAcquireSlot: vi.fn(async (_ttlMs: number) => true), sleep: vi.fn(async (_ms: number) => undefined) }
let service: OutboxRecoveryService

beforeEach(() => {
  vi.restoreAllMocks()
  logger.error.mockReset()
  getRegistry()?.resetMetrics()
  outbox = new InMemoryOutboxRepository()
  channels = new InMemoryMailChannelControlRepository()
  clock = 0
  cursors = new Map()
  processEvent.mockReset().mockResolvedValue('dispatched')
  inspector.inspectMailQueue.mockReset().mockResolvedValue(CALM)
  inspector.hasLiveJob.mockReset().mockResolvedValue(false)
  inspector.getSendStatus.mockReset().mockResolvedValue('none')
  pacing.tryAcquireSlot.mockReset().mockResolvedValue(true)
  pacing.sleep.mockReset().mockImplementation(async (ms) => void (clock += ms))
  service = new OutboxRecoveryService({
    outboxRepository: outbox,
    processor: { processEvent },
    channelControl: channels,
    queueInspector: inspector,
    pacing,
    cursorStore: {
      get: async (key) => cursors.get(key),
      set: async (key, id) => void (id === undefined ? cursors.delete(key) : cursors.set(key, id)),
    },
    now: () => NOW,
    monotonicMs: () => clock,
  })
})

function add(count: number, overrides: Partial<IOutboxEvent>): string[] {
  const first = outbox.items.length + 1
  const events = Array.from({ length: count }, (_, i) =>
    anOutboxEvent({ id: first + i, publicId: `e${first + i}`, occurredAt: at(-600), ...overrides }),
  )
  outbox.items.push(...events)
  return events.map(({ publicId }) => publicId)
}
const waiting = (count: number, overrides: Partial<IOutboxEvent> = {}) => add(count, overrides)
const stuck = (count: number, overrides: Partial<IOutboxEvent> = {}) =>
  add(count, { status: IOutboxEventStatus.SENDING, sendingAt: at(-300), ...overrides })
const dispatched = () => processEvent.mock.calls.map(([event]) => event.publicId)
/** The sum of the delays observed for this class. */
async function lateness(cls: string): Promise<number | undefined> {
  const text = (await getRegistry()?.getSingleMetricAsString('outbox_recovery_delay_seconds')) ?? ''
  const sum = new RegExp(`_sum\\{class="${cls}"\\} (\\S+)`).exec(text)
  return sum ? Number(sum[1]) : undefined
}
const lastSuccess = () => metricValue('outbox_recovery_last_success_timestamp_seconds')

describe('what a cycle picks up', () => {
  it('takes waiting and stuck events in turns, and says since when the stuck ones are', async () => {
    const [w1, w2] = waiting(2)
    const [s1, s2] = stuck(2)

    const report = await service.runCycle()

    expect(dispatched()).toEqual([w1, s1, w2, s2])
    expect(processEvent.mock.calls.map(([, stuckBefore]) => stuckBefore)).toEqual([
      undefined,
      at(-300),
      undefined,
      at(-300),
    ])
    expect(report).toMatchObject({ healthy: true, dispatchedPending: 2, dispatchedStuck: 2 })
    expect(await metricValue('outbox_recovery_events_total', { class: 'stuck', outcome: 'dispatched' })).toBe(2)
  })

  it('leaves what is too recent: the event is probably on its way', async () => {
    waiting(1, { occurredAt: at(-59) })
    stuck(1, { sendingAt: at(-299) })
    const [old] = waiting(1, { occurredAt: at(-60) })

    await service.runCycle()

    expect(dispatched()).toEqual([old])
  })

  it('leaves what has a job alive, and a stuck event another try is sending', async () => {
    const [alive] = waiting(1)
    const [sending] = stuck(1)
    inspector.hasLiveJob.mockImplementation(async (id) => id === alive)
    inspector.getSendStatus.mockImplementation(async (id) => (id === sending ? 'processing' : 'none'))

    const report = await service.runCycle()

    expect(dispatched()).toEqual([])
    expect(report).toMatchObject({ healthy: true, skippedLive: 2 })
    expect(await metricValue('outbox_recovery_events_total', { class: 'pending', outcome: 'live' })).toBe(1)
    expect(await metricValue('outbox_recovery_events_total', { class: 'stuck', outcome: 'live' })).toBe(1)
  })

  it('erases a stuck event whose e-mail already went out, instead of sending it again', async () => {
    stuck(1)
    inspector.getSendStatus.mockResolvedValue('completed')

    const report = await service.runCycle()

    expect(outbox.items).toHaveLength(0)
    expect(dispatched()).toEqual([])
    expect(report).toMatchObject({ healthy: true, reconciledCompleted: 1 })
  })

  it('does not count what the processor did not dispatch', async () => {
    waiting(1)
    processEvent.mockResolvedValue('contention')

    expect(await service.runCycle()).toMatchObject({ healthy: true, dispatchedPending: 0 })
    expect(await metricValue('outbox_recovery_events_total', { class: 'pending', outcome: 'contention' })).toBe(1)
  })
})

describe('a paused channel', () => {
  it('gets nothing, and the other channel goes on', async () => {
    await channels.pauseChannel('brevo', at(600), 'QUOTA_EXCEEDED')
    waiting(2, { type: VISITOR })
    const [staff] = waiting(1, { type: STAFF })

    const report = await service.runCycle()

    expect(dispatched()).toEqual([staff])
    expect(report.skippedPausedChannel).toBe(2)
    expect(await metricValue('outbox_recovery_events_total', { class: 'pending', outcome: 'channel_paused' })).toBe(2)
  })

  it('gets a single e-mail when it is time to find out whether the credentials work', async () => {
    await channels.pauseChannel('brevo', NOW, 'CREDENTIALS_REFUSED')
    const [first] = waiting(3, { type: VISITOR })
    const staff = waiting(2, { type: STAFF })

    await service.runCycle()

    expect(dispatched()).toEqual([first, ...staff])
  })

  it('still has its stuck events taken over: the worker puts them back to wait', async () => {
    await channels.pauseChannel('brevo', at(600), 'QUOTA_EXCEEDED')
    const [event] = stuck(1, { type: VISITOR })

    await service.runCycle()

    expect(dispatched()).toEqual([event])
  })

  it('shows in the metrics for every channel, with the reason', async () => {
    await channels.pauseChannel('cloudflare-worker', NOW, 'CREDENTIALS_REFUSED')
    await channels.pauseChannel('brevo', at(600), 'QUOTA_EXCEEDED')

    await service.runCycle()

    const paused = (channel: string, reason: string) => metricValue('mail_channel_paused', { channel, reason })
    expect(await paused('cloudflare-worker', 'CREDENTIALS_REFUSED')).toBe(1)
    expect(await paused('cloudflare-worker', 'QUOTA_EXCEEDED')).toBe(0)
    expect(await paused('brevo', 'QUOTA_EXCEEDED')).toBe(1)
    expect(await paused('brevo', 'CREDENTIALS_REFUSED')).toBe(0)
  })

  it('does not stop an event of a type this version does not know', async () => {
    const [event] = waiting(1, { type: 'FromTheFuture' })

    await service.runCycle()

    expect(dispatched()).toEqual([event])
  })
})

describe('when something does not answer', () => {
  const down = async () => err(new DatabaseQueryError(new Error('connection refused')))

  it.each<[string, () => unknown]>([
    ['the backlog', () => (outbox.shouldFailOn.getBacklogMetrics = true)],
    ['the waiting events', () => (outbox.shouldFailOn.findPendingDue = true)],
    ['the stuck events', () => (outbox.shouldFailOn.findStuck = true)],
    ['the channels', () => vi.spyOn(channels, 'getChannelState').mockImplementation(down)],
    ['the mail queue', () => inspector.inspectMailQueue.mockRejectedValue(new Error('Redis is down'))],
    ['the live jobs', () => inspector.hasLiveJob.mockRejectedValue(new Error('Redis is down'))],
    ['the pacing', () => pacing.tryAcquireSlot.mockRejectedValue(new Error('Redis is down'))],
    ['the claim', () => processEvent.mockRejectedValue(new Error('connection refused'))],
  ])('%s: the cycle is not a success', async (_what, breakIt) => {
    waiting(1)
    breakIt()

    expect(await service.runCycle()).toMatchObject({ healthy: false, dispatchedPending: 0 })

    expect(await lastSuccess()).toBe(0)
    expect(logger.error).toHaveBeenCalledOnce()
  })

  it('starts the next cycle at the event it could not handle', async () => {
    const [first, second] = waiting(60)
    processEvent.mockResolvedValueOnce('dispatched').mockRejectedValueOnce(new Error('connection refused'))
    await service.runCycle()
    processEvent.mockClear()
    outbox.items = outbox.items.filter(({ publicId }) => publicId !== first)

    await service.runCycle()

    expect(dispatched()[0]).toBe(second)
  })

  it('records the success once everything answers again, even with nothing to do', async () => {
    await service.runCycle()

    expect(await lastSuccess()).toBe(NOW.getTime() / 1_000)
  })
})

describe('how fast it goes', () => {
  it('waits for its turn between two e-mails', async () => {
    waiting(1)
    pacing.tryAcquireSlot.mockResolvedValueOnce(false).mockResolvedValueOnce(false)

    await service.runCycle()

    expect(pacing.tryAcquireSlot).toHaveBeenCalledWith(1_500)
    expect(pacing.sleep.mock.calls).toEqual([[500], [500]])
    expect(processEvent).toHaveBeenCalledOnce()
  })

  it('stops at its time limit, and the event whose turn did not come is the next one', async () => {
    const [first] = waiting(60)
    pacing.tryAcquireSlot.mockResolvedValue(false)

    expect(await service.runCycle()).toMatchObject({ healthy: true, dispatchedPending: 0 })

    expect(clock).toBe(27_000)
    pacing.tryAcquireSlot.mockResolvedValue(true)
    clock = 0
    await service.runCycle()
    expect(dispatched()[0]).toBe(first)
  })

  it('stops between two e-mails when the process is shutting down, without calling it a success', async () => {
    waiting(5)
    const shutdown = new AbortController()
    processEvent.mockImplementation(async () => {
      shutdown.abort()
      return 'dispatched'
    })

    expect(await service.runCycle(shutdown.signal)).toMatchObject({ healthy: false, dispatchedPending: 1 })

    expect(await lastSuccess()).toBe(0)
  })

  it('also stops while waiting for its turn', async () => {
    waiting(1)
    const shutdown = new AbortController()
    pacing.tryAcquireSlot.mockResolvedValue(false)
    pacing.sleep.mockImplementation(async () => {
      shutdown.abort()
    })

    await service.runCycle(shutdown.signal)

    expect(pacing.sleep).toHaveBeenCalledOnce()
    expect(processEvent).not.toHaveBeenCalled()
  })

  it('sends at most 10 of each class per cycle', async () => {
    waiting(15)
    stuck(15)

    expect(await service.runCycle()).toMatchObject({ dispatchedPending: 10, dispatchedStuck: 10 })
  })

  it.each([
    ['waiting', waiting, { dispatchedPending: 10, dispatchedStuck: 0 }],
    ['stuck', stuck, { dispatchedPending: 0, dispatchedStuck: 10 }],
  ])('keeps the 10 when only %s ones exist: the room of the other class is not theirs', async (_class, fill, sent) => {
    fill(15)

    expect(await service.runCycle()).toMatchObject(sent)
  })

  it('goes on from where it stopped, and starts over after the last page', async () => {
    const events = waiting(60)
    processEvent.mockResolvedValue('contention')

    await service.runCycle()
    expect(dispatched()).toEqual(events.slice(0, 50))
    await service.runCycle()
    expect(dispatched().slice(50)).toEqual(events.slice(50))
    await service.runCycle()

    expect(dispatched()[60]).toBe(events[0])
  })
})

describe('with the mail queue filling up', () => {
  it('does nothing while it is paused, and that is not a failure', async () => {
    waiting(1)
    inspector.inspectMailQueue.mockResolvedValue({ ...CALM, isPaused: true })

    expect(await service.runCycle()).toMatchObject({ healthy: true, dispatchedPending: 0 })
    expect(await lastSuccess()).toBeGreaterThan(0)
  })

  it('looks again every 5 e-mails, and stops when only urgent ones may go', async () => {
    waiting(20)
    inspector.inspectMailQueue.mockResolvedValueOnce(CALM).mockResolvedValue({ ...CALM, waitingCount: 150 })

    expect((await service.runCycle()).dispatchedPending).toBe(5)
  })

  it('stops as soon as the queue is paused in the middle of a cycle', async () => {
    waiting(20)
    inspector.inspectMailQueue.mockResolvedValueOnce(CALM).mockResolvedValue({ ...CALM, isPaused: true })

    expect(await service.runCycle()).toMatchObject({ healthy: true, dispatchedPending: 5 })
  })

  it('stops when the queue empties too: the urgent ones at hand are no longer the only ones', async () => {
    waiting(20, { expiresAt: at(900) })
    inspector.inspectMailQueue.mockResolvedValue({ ...CALM, waitingCount: 150 })

    expect((await service.runCycle()).dispatchedPending).toBe(2)
  })

  it('goes on, more slowly, when it is only a little fuller', async () => {
    waiting(20)
    inspector.inspectMailQueue.mockResolvedValueOnce(CALM).mockResolvedValue({ ...CALM, waitingCount: 80 })
    stuck(20)

    expect(await service.runCycle()).toMatchObject({ dispatchedPending: 5, dispatchedStuck: 5 })
  })

  it('sends only what expires, without losing the place among the others', async () => {
    const ordinary = waiting(60)
    processEvent.mockResolvedValue('contention')
    await service.runCycle()
    const [reset] = waiting(1, { expiresAt: at(900) })
    processEvent.mockClear()

    inspector.inspectMailQueue.mockResolvedValue({ ...CALM, waitingCount: 150 })
    await service.runCycle()
    expect(dispatched()).toEqual([reset])

    inspector.inspectMailQueue.mockResolvedValue(CALM)
    await service.runCycle()
    expect(dispatched()[1]).toBe(ordinary[50])
  })

  it('with room for a single e-mail, neither class waits forever', async () => {
    waiting(3, { expiresAt: at(900) })
    stuck(3, { expiresAt: at(900) })
    inspector.inspectMailQueue.mockResolvedValue({ ...CALM, waitingCount: 500 })

    const first = await service.runCycle()
    const second = await service.runCycle()

    expect([first.dispatchedPending, first.dispatchedStuck]).toEqual([1, 0])
    expect([second.dispatchedPending, second.dispatchedStuck]).toEqual([0, 1])
  })
})

describe('the numbers it publishes', () => {
  it('the age of the backlog, and how late each e-mail left', async () => {
    waiting(1, { occurredAt: at(-600), nextAttemptAt: at(-90) })
    stuck(1, { sendingAt: at(-420) })

    await service.runCycle()

    expect(await metricValue('outbox_oldest_pending_age_seconds')).toBe(600)
    expect(await metricValue('outbox_oldest_due_age_seconds')).toBe(90)
    expect(await metricValue('outbox_stuck_sending_events')).toBe(1)
    expect([await lateness('pending'), await lateness('stuck')]).toEqual([90, 120])
  })

  it('counts a new event as late only after its first minute', async () => {
    waiting(1, { occurredAt: at(-70) })

    await service.runCycle()

    expect(await lateness('pending')).toBe(10)
  })
})

describe('computeRecoveryBudget', () => {
  it.each([
    [0, 0, 20, false],
    [50, 30_000, 20, false],
    [51, 0, 10, false],
    [0, 30_001, 10, false],
    [100, 60_000, 10, false],
    [101, 0, 2, true],
    [0, 60_001, 2, true],
    [200, 120_000, 2, true],
    [201, 0, 1, true],
    [0, 120_001, 1, true],
  ])(
    '%i waiting, the oldest for %i ms: at most %i, only urgent: %s',
    (waitingCount, oldestReadyAgeMs, maxTotal, priorityOnly) => {
      expect(computeRecoveryBudget({ waitingCount, oldestReadyAgeMs, isPaused: false })).toMatchObject({
        maxTotal,
        priorityOnly,
      })
    },
  )
})
