import { describe, it, expect, vi, beforeEach } from 'vitest'

const {
  mockMailChannelPausedSet,
  mockOldestDueAgeSet,
  mockOldestPendingAgeSet,
  mockRecoveryCycleEndTimer,
  mockRecoveryCycleStartTimer,
  mockRecoveryDelayObserve,
  mockRecoveryEventsInc,
  mockRecoveryLastSuccessSet,
  mockStuckSendingGaugeSet,
} = vi.hoisted(() => {
  const mockRecoveryCycleEndTimer = vi.fn()
  return {
    mockMailChannelPausedSet: vi.fn(),
    mockOldestDueAgeSet: vi.fn(),
    mockOldestPendingAgeSet: vi.fn(),
    mockRecoveryCycleEndTimer,
    mockRecoveryCycleStartTimer: vi.fn(() => mockRecoveryCycleEndTimer),
    mockRecoveryDelayObserve: vi.fn(),
    mockRecoveryEventsInc: vi.fn(),
    mockRecoveryLastSuccessSet: vi.fn(),
    mockStuckSendingGaugeSet: vi.fn(),
  }
})

vi.mock('@infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('@infra/metrics/outbox-metrics', () => ({
  collectMetricsMailChannelPaused: { set: (...args: unknown[]) => mockMailChannelPausedSet(...args) },
  collectMetricsOutboxOldestDueAge: { set: (...args: unknown[]) => mockOldestDueAgeSet(...args) },
  collectMetricsOutboxOldestPendingAge: { set: (...args: unknown[]) => mockOldestPendingAgeSet(...args) },
  collectMetricsOutboxRecoveryCycleDuration: { startTimer: () => mockRecoveryCycleStartTimer() },
  collectMetricsOutboxRecoveryDelay: { observe: (...args: unknown[]) => mockRecoveryDelayObserve(...args) },
  collectMetricsOutboxRecoveryEvents: { inc: (...args: unknown[]) => mockRecoveryEventsInc(...args) },
  collectMetricsOutboxRecoveryLastSuccess: { set: (...args: unknown[]) => mockRecoveryLastSuccessSet(...args) },
  collectMetricsOutboxStuckSendingGauge: { set: (...args: unknown[]) => mockStuckSendingGaugeSet(...args) },
}))

import { computeRecoveryBudget } from './outbox-recovery-backpressure'
import { OutboxRecoveryService, type OutboxRecoveryDeps } from './outbox-recovery'
import { InMemoryOutboxRepository } from '@infra/outbox/repositories/in-memory-outbox.repository'
import {
  IOutboxEventStatus,
  type IOutboxEvent,
  type IOutboxRepository,
} from '@infra/outbox/repositories/outbox-repository.interface'
import { InMemoryMailChannelControlRepository } from '@infra/mail/repositories/in-memory-mail-channel-control.repository'
import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'
import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { InfrastructureError } from '@common/errors/infrastructure-error'
import { logger } from '@infra/logger'
import { err, isOk, ok } from '@common/utils/result'
import type { OutboxProcessor } from './outbox-processor'

class RecoveryTestError extends InfrastructureError {
  constructor(message = 'falha de infra injetada') {
    super({ code: 'RECOVERY_TEST_ERROR', message })
  }
}

function makeBaseDeps(repo: InMemoryOutboxRepository, overrides: Partial<OutboxRecoveryDeps> = {}): OutboxRecoveryDeps {
  const cursors = new Map<string, number | undefined>()
  const processEventWithOutcome = vi.fn(async () => 'dispatched' as const)
  const processor = { processEventWithOutcome } as unknown as OutboxProcessor

  return {
    outboxRepository: repo,
    processor,
    queueInspector: {
      inspectMailQueue: vi.fn(async () => ({
        waitingCount: 0,
        oldestReadyAgeMs: 0,
        isPaused: false,
        healthy: true,
      })),
      hasLiveJob: vi.fn(async () => 'absent' as const),
      getIdempotencyStatus: vi.fn(async () => 'none' as const),
    },
    pacing: {
      tryAcquireSlot: vi.fn(async () => 'acquired' as const),
      sleep: vi.fn(async () => undefined),
    },
    cursorStore: {
      get: vi.fn(async (cls) => cursors.get(cls)),
      set: vi.fn(async (cls, id) => {
        cursors.set(cls, id)
      }),
    },
    now: () => new Date('2026-12-30T12:00:00.000Z'),
    monotonicMs: () => 0,
    ...overrides,
  }
}

describe('computeRecoveryBudget (T07: 5-tier backpressure matrix)', () => {
  it('picks the most restrictive tier between waitingCount and oldestReadyAgeMs', () => {
    expect(
      computeRecoveryBudget({ waitingCount: 50, oldestReadyAgeMs: 30_000, isPaused: false, healthy: true }),
    ).toEqual({
      pendingMax: 10,
      stuckMax: 10,
      priorityOnly: false,
      maxTotal: 20,
    })
    expect(
      computeRecoveryBudget({ waitingCount: 51, oldestReadyAgeMs: 5_000, isPaused: false, healthy: true }),
    ).toEqual({
      pendingMax: 5,
      stuckMax: 5,
      priorityOnly: false,
      maxTotal: 10,
    })
    expect(
      computeRecoveryBudget({ waitingCount: 10, oldestReadyAgeMs: 61_000, isPaused: false, healthy: true }),
    ).toEqual({
      pendingMax: 2,
      stuckMax: 2,
      priorityOnly: true,
      maxTotal: 2,
    })
    expect(
      computeRecoveryBudget({ waitingCount: 201, oldestReadyAgeMs: 1_000, isPaused: false, healthy: true }),
    ).toEqual({
      pendingMax: 1,
      stuckMax: 1,
      priorityOnly: true,
      maxTotal: 1,
    })
    expect(
      computeRecoveryBudget({ waitingCount: 0, oldestReadyAgeMs: 0, isPaused: true, healthy: true }).maxTotal,
    ).toBe(0)
    expect(
      computeRecoveryBudget({ waitingCount: 0, oldestReadyAgeMs: 0, isPaused: false, healthy: false }).maxTotal,
    ).toBe(0)
  })
})

describe('OutboxRecoveryService (Seam 2A: T01, T02, T03, T04, T06, T15 + Dual-Channel)', () => {
  let repo: InMemoryOutboxRepository

  beforeEach(() => {
    vi.clearAllMocks()
    repo = new InMemoryOutboxRepository()
  })

  it('T01 & T02: respects 60s PENDING minimum age and 5-minute STUCK_SENDING_MS exact boundary (4m59.999s excluded, 5m00s included)', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    const p59 = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    const p60 = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    const sNotYet = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    const sExact = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    if (!isOk(p59) || !isOk(p60) || !isOk(sNotYet) || !isOk(sExact)) throw new Error('setup')

    repo.items[0].occurredAt = new Date(now.getTime() - 59_000)
    repo.items[1].occurredAt = new Date(now.getTime() - 60_000)
    repo.items[2].status = IOutboxEventStatus.SENDING
    repo.items[2].sendingAt = new Date(now.getTime() - 299_999)
    repo.items[3].status = IOutboxEventStatus.SENDING
    repo.items[3].sendingAt = new Date(now.getTime() - 300_000)

    const deps = makeBaseDeps(repo, { now: () => now })
    const findStuckSpy = vi.spyOn(repo, 'findStuck')
    const findStuckCursorSpy = vi.spyOn(repo, 'findStuckCursor')
    const service = new OutboxRecoveryService(deps)
    const report = await service.runCycle()

    expect(report).toEqual({
      healthy: true,
      dispatchedPending: 1,
      dispatchedStuck: 1,
      skippedLive: 0,
      skippedPausedChannel: 0,
      reconciledCompleted: 0,
      admittedTotal: 2,
    })
    const calls = vi.mocked(deps.processor.processEventWithOutcome).mock.calls
    expect(calls.map(([ev]) => ev.publicId)).toEqual([p60.value.publicId, sExact.value.publicId])
    expect(calls[0][1]).toBeUndefined()
    expect(calls[1][1]).toEqual(new Date(now.getTime() - OUTBOX_CONSTANTS.THRESHOLDS.STUCK_SENDING_MS))
    expect(findStuckCursorSpy).toHaveBeenCalledOnce()
    expect(findStuckSpy).not.toHaveBeenCalled()
    expect(deps.cursorStore.get).toHaveBeenCalledWith('pending')
    expect(deps.cursorStore.get).toHaveBeenCalledWith('stuck')
    expect(deps.cursorStore.set).toHaveBeenCalledWith('pending', undefined)
    expect(deps.cursorStore.set).toHaveBeenCalledWith('stuck', undefined)
    expect(mockRecoveryEventsInc).toHaveBeenCalledWith({ class: 'pending', outcome: 'dispatched' })
    expect(mockRecoveryEventsInc).toHaveBeenCalledWith({ class: 'stuck', outcome: 'dispatched' })
    expect(mockRecoveryLastSuccessSet).toHaveBeenCalledExactlyOnceWith(now.getTime() / 1000)
    expect(mockRecoveryCycleEndTimer).toHaveBeenCalledOnce()
  })

  it('T04: skips live jobs without re-claiming and persists cursor so subsequent candidates advance', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    const e1 = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    const e2 = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    if (!isOk(e1) || !isOk(e2)) throw new Error('setup')
    repo.items[0].occurredAt = new Date(now.getTime() - 120_000)
    repo.items[1].occurredAt = new Date(now.getTime() - 120_000)

    const deps = makeBaseDeps(repo, { now: () => now })
    vi.mocked(deps.queueInspector.hasLiveJob).mockImplementation(async (id) =>
      id === e1.value.publicId ? 'live' : 'absent',
    )

    const service = new OutboxRecoveryService(deps)
    const report = await service.runCycle()

    expect(report.skippedLive).toBe(1)
    expect(report.dispatchedPending).toBe(1)
    expect(report.admittedTotal).toBe(1)
    expect(vi.mocked(deps.processor.processEventWithOutcome)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(deps.processor.processEventWithOutcome).mock.calls[0][0].publicId).toBe(e2.value.publicId)
    expect(mockRecoveryEventsInc).toHaveBeenCalledWith({ class: 'pending', outcome: 'live' })
    expect(deps.queueInspector.inspectMailQueue).toHaveBeenCalledTimes(1)
  })

  it('T06: inconclusive Redis / queue inspection admits zero events and leaves rows untouched', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    const e1 = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    const e2 = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    if (!isOk(e1) || !isOk(e2)) throw new Error('setup')
    repo.items[0].occurredAt = new Date(now.getTime() - 120_000)
    repo.items[1].occurredAt = new Date(now.getTime() - 120_000)

    const deps = makeBaseDeps(repo, { now: () => now })
    vi.mocked(deps.queueInspector.hasLiveJob).mockResolvedValueOnce('unknown')

    const service = new OutboxRecoveryService(deps)
    const report = await service.runCycle()

    expect(report.dispatchedPending).toBe(0)
    expect(deps.queueInspector.hasLiveJob).toHaveBeenCalledTimes(1)
    expect(vi.mocked(deps.processor.processEventWithOutcome)).not.toHaveBeenCalled()
  })

  it('T15: reconciles DB deletion directly when SENDING event already has completed idempotency mark without re-sending', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    const e1 = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    const e2 = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    if (!isOk(e1) || !isOk(e2)) throw new Error('setup')
    await repo.claim({ publicId: e1.value.publicId, fromStatus: IOutboxEventStatus.PENDING, expectedVersion: 0 })
    await repo.claim({ publicId: e2.value.publicId, fromStatus: IOutboxEventStatus.PENDING, expectedVersion: 0 })
    repo.items[0].sendingAt = new Date(now.getTime() - 360_000)
    repo.items[1].sendingAt = new Date(now.getTime() - 360_000)

    const deps = makeBaseDeps(repo, { now: () => now })
    vi.mocked(deps.queueInspector.getIdempotencyStatus).mockResolvedValueOnce('completed').mockResolvedValueOnce('none')

    const service = new OutboxRecoveryService(deps)
    const report = await service.runCycle()

    expect(report.reconciledCompleted).toBe(1)
    expect(report.dispatchedStuck).toBe(1)
    expect(repo.items).toHaveLength(1)
    expect(repo.items[0].publicId).toBe(e2.value.publicId)
    expect(mockRecoveryEventsInc).toHaveBeenCalledWith({ class: 'stuck', outcome: 'reconciled' })
    expect(vi.mocked(deps.processor.processEventWithOutcome)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(deps.processor.processEventWithOutcome).mock.calls[0][0].publicId).toBe(e2.value.publicId)
  })

  it('Dual-Channel isolation: when brevo is paused, skips brevo-only events and still recovers non-brevo-only events', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    const channelControl = new InMemoryMailChannelControlRepository()
    await channelControl.pauseChannel('brevo', new Date(now.getTime() + 3_600_000), 'BREVO_QUOTA_EXCEEDED')

    const pwd = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.PASSWORD_RESET_REQUESTED,
      payload: {
        userPublicId: 'usr-1',
        name: 'Maria',
        email: 'maria@example.com',
        token: 'tok-1',
        tokenExpiresAt: new Date(now.getTime() + 1_200_000).toISOString(),
      },
      expiresAt: new Date(now.getTime() + 1_200_000),
    })
    // Even if pendingRecipients is ['user'], CHURCH_SEARCH_LEAD_CREATED is NEVER brevo-only
    const church = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.CHURCH_SEARCH_LEAD_CREATED,
      payload: {
        email: 'lead@example.com',
        cep: '21240440',
        mode: 'transport',
        nearestChurchName: 'Igreja Teste',
        searchedAt: now.toISOString(),
      },
    })
    const formUserOnly = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    const formBoth = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    const formEmpty = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    const formStaffOnly = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    const formEmptyKey = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    if (
      !isOk(pwd) ||
      !isOk(church) ||
      !isOk(formUserOnly) ||
      !isOk(formBoth) ||
      !isOk(formEmpty) ||
      !isOk(formStaffOnly) ||
      !isOk(formEmptyKey)
    ) {
      throw new Error('setup')
    }
    for (const item of repo.items) item.occurredAt = new Date(now.getTime() - 120_000)
    repo.items[1].pendingRecipients = ['user']
    repo.items[2].pendingRecipients = ['user']
    repo.items[3].pendingRecipients = ['user', 'staff']
    repo.items[4].pendingRecipients = []
    repo.items[5].pendingRecipients = ['staff']
    repo.items[6].pendingRecipients = ['']

    const deps = makeBaseDeps(repo, { now: () => now, channelControl })
    const service = new OutboxRecoveryService(deps)
    const report = await service.runCycle()

    expect(report.skippedPausedChannel).toBe(2)
    expect(report.dispatchedPending).toBe(5)
    expect(mockMailChannelPausedSet).toHaveBeenCalledWith({ channel: 'brevo' }, 1)
    expect(mockRecoveryEventsInc).toHaveBeenCalledWith({ class: 'pending', outcome: 'deferred' })
    const dispatchedIds = vi.mocked(deps.processor.processEventWithOutcome).mock.calls.map(([ev]) => ev.publicId)
    expect(dispatchedIds).toEqual([
      church.value.publicId,
      formBoth.value.publicId,
      formEmpty.value.publicId,
      formStaffOnly.value.publicId,
      formEmptyKey.value.publicId,
    ])
  })

  it('channelControl absent, active (not paused), or returning error all treat brevo as unpaused and dispatch PasswordReset', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    const pwd = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.PASSWORD_RESET_REQUESTED,
      payload: {
        userPublicId: 'usr-1',
        name: 'Maria',
        email: 'maria@example.com',
        token: 'tok-1',
        tokenExpiresAt: new Date(now.getTime() + 1_200_000).toISOString(),
      },
      expiresAt: new Date(now.getTime() + 1_200_000),
    })
    if (!isOk(pwd)) throw new Error('setup')
    repo.items[0].occurredAt = new Date(now.getTime() - 120_000)

    // 1. No channelControl wired
    const rNoControl = await new OutboxRecoveryService(makeBaseDeps(repo, { now: () => now })).runCycle()
    expect(rNoControl.dispatchedPending).toBe(1)
    expect(rNoControl.skippedPausedChannel).toBe(0)

    // 2. channelControl active (paused = false)
    const activeControl = new InMemoryMailChannelControlRepository()
    const rActive = await new OutboxRecoveryService(
      makeBaseDeps(repo, { now: () => now, channelControl: activeControl }),
    ).runCycle()
    expect(rActive.dispatchedPending).toBe(1)
    expect(mockMailChannelPausedSet).toHaveBeenCalledWith({ channel: 'brevo' }, 0)

    // 3. channelControl returns err
    mockMailChannelPausedSet.mockClear()
    const failingControl = {
      getChannelState: vi.fn().mockResolvedValue(err(new RecoveryTestError('channel err'))),
      pauseChannel: vi.fn(),
      resumeChannel: vi.fn(),
      recordSuccess: vi.fn(),
    }
    const rErr = await new OutboxRecoveryService(
      makeBaseDeps(repo, { now: () => now, channelControl: failingControl }),
    ).runCycle()
    expect(rErr.dispatchedPending).toBe(1)
    expect(mockMailChannelPausedSet).toHaveBeenCalledWith({ channel: 'brevo' }, 0)
  })

  it('handles processing/unknown idempotency, pacing busy->acquired (500ms cap), pacing timeout, and pacing error', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    const s1 = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: { name: 'Ana', email: 'ana@example.com', decisaoPorCristo: false },
    })
    const s2 = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: { name: 'Bia', email: 'bia@example.com', decisaoPorCristo: false },
    })
    const p1 = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: { name: 'Caio', email: 'caio@example.com', decisaoPorCristo: false },
    })
    if (!isOk(s1) || !isOk(s2) || !isOk(p1)) throw new Error('setup')
    await repo.claim({ publicId: s1.value.publicId, fromStatus: IOutboxEventStatus.PENDING, expectedVersion: 0 })
    await repo.claim({ publicId: s2.value.publicId, fromStatus: IOutboxEventStatus.PENDING, expectedVersion: 0 })
    repo.items[0].sendingAt = new Date(now.getTime() - 400_000)
    repo.items[1].sendingAt = new Date(now.getTime() - 400_000)
    repo.items[2].occurredAt = new Date(now.getTime() - 120_000)

    const deps = makeBaseDeps(repo, { now: () => now })
    vi.mocked(deps.queueInspector.getIdempotencyStatus)
      .mockResolvedValueOnce('processing')
      .mockResolvedValueOnce('none')
    vi.mocked(deps.pacing.tryAcquireSlot).mockResolvedValueOnce('busy').mockResolvedValueOnce('acquired')

    const report = await new OutboxRecoveryService(deps).runCycle()
    expect(report.skippedLive).toBe(1)
    expect(report.dispatchedPending).toBe(1)
    expect(report.dispatchedStuck).toBe(1)
    expect(deps.pacing.sleep).toHaveBeenCalledExactlyOnceWith(500)
    expect(mockRecoveryEventsInc).toHaveBeenCalledWith({ class: 'stuck', outcome: 'live' })

    // Unknown idempotency aborts immediately without processing remaining stuck events
    const depsUnknownIdem = makeBaseDeps(repo, { now: () => now })
    vi.mocked(depsUnknownIdem.queueInspector.getIdempotencyStatus).mockResolvedValueOnce('unknown')
    const rUnknownIdem = await new OutboxRecoveryService(depsUnknownIdem).runCycle()
    expect(rUnknownIdem.dispatchedStuck).toBe(0)
    expect(depsUnknownIdem.queueInspector.getIdempotencyStatus).toHaveBeenCalledTimes(1)

    // Pacing error aborts admission cleanly
    const deps3 = makeBaseDeps(repo, { now: () => now })
    vi.mocked(deps3.pacing.tryAcquireSlot).mockResolvedValueOnce('error')
    const r3 = await new OutboxRecoveryService(deps3).runCycle()
    expect(r3.admittedTotal).toBe(0)

    // Pacing stays busy until cycle time budget runs out -> waitForPacingSlot returns false
    let tick = 0
    const depsTimeout = makeBaseDeps(repo, {
      now: () => now,
      monotonicMs: () => tick,
    })
    vi.mocked(depsTimeout.pacing.tryAcquireSlot).mockResolvedValue('busy')
    vi.mocked(depsTimeout.pacing.sleep).mockImplementation(async () => {
      tick = OUTBOX_CONSTANTS.RECOVERY.CYCLE_BUDGET_MS
    })
    const rTimeout = await new OutboxRecoveryService(depsTimeout).runCycle()
    expect(rTimeout.admittedTotal).toBe(0)
    expect(depsTimeout.processor.processEventWithOutcome).not.toHaveBeenCalled()
  })

  it('handles unhealthy snapshot, paused mail queue (budget 0), non-dispatched outcome, and default now/monotonic functions', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    const e1 = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    if (!isOk(e1)) throw new Error('setup')
    repo.items[0].occurredAt = new Date(now.getTime() - 120_000)

    // Unhealthy snapshot returns healthy=false, does not fetch candidates or stamp lastSuccess, still ends timer
    const findPendingDueSpy = vi.spyOn(repo, 'findPendingDue')
    const depsUnhealthy = makeBaseDeps(repo, { now: () => now })
    vi.mocked(depsUnhealthy.queueInspector.inspectMailQueue).mockResolvedValueOnce({
      waitingCount: 0,
      oldestReadyAgeMs: 0,
      isPaused: false,
      healthy: false,
    })
    const rUnhealthy = await new OutboxRecoveryService(depsUnhealthy).runCycle()
    expect(rUnhealthy.healthy).toBe(false)
    expect(findPendingDueSpy).not.toHaveBeenCalled()
    expect(mockRecoveryLastSuccessSet).not.toHaveBeenCalled()
    expect(mockRecoveryCycleEndTimer).toHaveBeenCalledOnce()

    // Paused queue (healthy=true, budget.maxTotal=0) marks healthy=true and skips candidate fetch
    vi.clearAllMocks()
    const depsPaused = makeBaseDeps(repo, { now: () => now })
    vi.mocked(depsPaused.queueInspector.inspectMailQueue).mockResolvedValueOnce({
      waitingCount: 0,
      oldestReadyAgeMs: 0,
      isPaused: true,
      healthy: true,
    })
    const rPaused = await new OutboxRecoveryService(depsPaused).runCycle()
    expect(rPaused.healthy).toBe(true)
    expect(findPendingDueSpy).not.toHaveBeenCalled()
    expect(mockRecoveryLastSuccessSet).toHaveBeenCalledExactlyOnceWith(now.getTime() / 1000)

    // Non-dispatched processor outcome (contention) does not record dispatch or delay
    vi.clearAllMocks()
    const depsContention = makeBaseDeps(repo, { now: () => now })
    vi.mocked(depsContention.processor.processEventWithOutcome).mockResolvedValueOnce('contention')
    const rContention = await new OutboxRecoveryService(depsContention).runCycle()
    expect(rContention.admittedTotal).toBe(0)
    expect(rContention.dispatchedPending).toBe(0)
    expect(mockRecoveryDelayObserve).not.toHaveBeenCalled()
    expect(mockRecoveryEventsInc).toHaveBeenCalledWith({ class: 'pending', outcome: 'contention' })

    // Default now() and monotonicMs() when omitted from deps
    vi.clearAllMocks()
    vi.useFakeTimers({ now })
    const perfSpy = vi
      .spyOn(performance, 'now')
      .mockReturnValueOnce(1_000)
      .mockReturnValueOnce(1_000 + OUTBOX_CONSTANTS.RECOVERY.CYCLE_BUDGET_MS)
    try {
      const base = makeBaseDeps(repo)
      const { now: _n, monotonicMs: _m, ...withoutClocks } = base
      const rDefault = await new OutboxRecoveryService(withoutClocks).runCycle()
      expect(rDefault.healthy).toBe(true)
      expect(rDefault.admittedTotal).toBe(0)
      expect(mockRecoveryLastSuccessSet).toHaveBeenCalledExactlyOnceWith(now.getTime() / 1000)
    } finally {
      perfSpy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('alternates pending and stuck round-robin, enforces per-class caps, total budget, time budget, and pressure recheck every 5', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    const pendingIds: string[] = []
    const stuckIds: string[] = []

    for (let i = 0; i < 6; i++) {
      const p = await repo.create({
        status: IOutboxEventStatus.PENDING,
        type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
        payload: {},
      })
      if (!isOk(p)) throw new Error('setup')
      p.value.occurredAt = new Date(now.getTime() - 120_000)
      pendingIds.push(p.value.publicId)
    }
    for (let i = 0; i < 6; i++) {
      const s = await repo.create({
        status: IOutboxEventStatus.PENDING,
        type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
        payload: {},
      })
      if (!isOk(s)) throw new Error('setup')
      await repo.claim({ publicId: s.value.publicId, fromStatus: IOutboxEventStatus.PENDING, expectedVersion: 0 })
      const row = repo.items.find((r) => r.publicId === s.value.publicId)!
      row.sendingAt = new Date(now.getTime() - 400_000)
      stuckIds.push(s.value.publicId)
    }

    // 1. Round-robin alternation + Tier 1 per-class cap (pendingMax=5, stuckMax=5, maxTotal=10)
    const depsTier1 = makeBaseDeps(repo, { now: () => now })
    vi.mocked(depsTier1.queueInspector.inspectMailQueue).mockResolvedValue({
      waitingCount: 60,
      oldestReadyAgeMs: 0,
      isPaused: false,
      healthy: true,
    })
    const rTier1 = await new OutboxRecoveryService(depsTier1).runCycle()
    expect(rTier1.dispatchedPending).toBe(5)
    expect(rTier1.dispatchedStuck).toBe(5)
    expect(rTier1.admittedTotal).toBe(10)
    const order = vi.mocked(depsTier1.processor.processEventWithOutcome).mock.calls.map(([ev]) => ev.publicId)
    expect(order.slice(0, 4)).toEqual([pendingIds[0], stuckIds[0], pendingIds[1], stuckIds[1]])

    // 2. Tier 2 total cap (pendingMax=2, stuckMax=2, maxTotal=2) stops at 2 total
    const depsTier2 = makeBaseDeps(repo, { now: () => now })
    vi.mocked(depsTier2.queueInspector.inspectMailQueue).mockResolvedValueOnce({
      waitingCount: 150,
      oldestReadyAgeMs: 0,
      isPaused: false,
      healthy: true,
    })
    // Tier 2 is priorityOnly -> mark events expiring so they are selected
    for (const item of repo.items) item.expiresAt = new Date(now.getTime() + 600_000)
    const rTier2 = await new OutboxRecoveryService(depsTier2).runCycle()
    expect(rTier2.admittedTotal).toBe(2)

    // 3. Pressure recheck at admittedTotal === 5 pauses mid-cycle (nextBudget.maxTotal === 0)
    const depsRecheckPause = makeBaseDeps(repo, { now: () => now })
    vi.mocked(depsRecheckPause.queueInspector.inspectMailQueue)
      .mockResolvedValueOnce({ waitingCount: 0, oldestReadyAgeMs: 0, isPaused: false, healthy: true })
      .mockResolvedValueOnce({ waitingCount: 0, oldestReadyAgeMs: 0, isPaused: true, healthy: true })
    const rRecheckPause = await new OutboxRecoveryService(depsRecheckPause).runCycle()
    expect(rRecheckPause.admittedTotal).toBe(5)
    expect(depsRecheckPause.queueInspector.inspectMailQueue).toHaveBeenCalledTimes(2)

    // 4. Pressure recheck at admittedTotal === 5 downgrades budget (Object.assign updates state.budget)
    const onlyPendingRepo = new InMemoryOutboxRepository()
    for (let i = 0; i < 8; i++) {
      const p = await onlyPendingRepo.create({
        status: IOutboxEventStatus.PENDING,
        type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
        payload: {},
      })
      if (!isOk(p)) throw new Error('setup')
      p.value.occurredAt = new Date(now.getTime() - 120_000)
    }
    const depsDowngrade = makeBaseDeps(onlyPendingRepo, { now: () => now })
    vi.mocked(depsDowngrade.queueInspector.inspectMailQueue)
      .mockResolvedValueOnce({ waitingCount: 0, oldestReadyAgeMs: 0, isPaused: false, healthy: true })
      .mockResolvedValueOnce({ waitingCount: 60, oldestReadyAgeMs: 0, isPaused: false, healthy: true })
    const rDowngrade = await new OutboxRecoveryService(depsDowngrade).runCycle()
    expect(rDowngrade.dispatchedPending).toBe(5)
    expect(rDowngrade.admittedTotal).toBe(5)

    // 5. Monotonic cycle time budget: non-zero startMono (15_000) allows first event, stops at exact 15_000 + CYCLE_BUDGET_MS
    let calls = 0
    const monoValues = [
      15_000, // startMono
      15_000, // while check 1
      15_000, // waitForPacingSlot check 1
      15_000 + OUTBOX_CONSTANTS.RECOVERY.CYCLE_BUDGET_MS, // while check 2 (exact boundary -> stop)
    ]
    const depsTimeBudget = makeBaseDeps(onlyPendingRepo, {
      now: () => now,
      monotonicMs: () => monoValues[calls++] ?? 15_000 + OUTBOX_CONSTANTS.RECOVERY.CYCLE_BUDGET_MS,
    })
    const rTimeBudget = await new OutboxRecoveryService(depsTimeBudget).runCycle()
    expect(rTimeBudget.admittedTotal).toBe(1)
  })

  it('observes exact recovery delay for pending (occurredAt, nextAttemptAt, stale sendingAt) and stuck (with/without sendingAt)', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    const pOcc = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    const pNext = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    const pWithStaleSending = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    const sNormal = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    if (!isOk(pOcc) || !isOk(pNext) || !isOk(pWithStaleSending) || !isOk(sNormal)) throw new Error('setup')

    // pOcc: occurredAt = now - 100s -> minPending = now - 40s -> delay = 40s
    pOcc.value.occurredAt = new Date(now.getTime() - 100_000)
    // pNext: occurredAt = now - 200s, nextAttemptAt = now - 10s -> delay = 10s
    pNext.value.occurredAt = new Date(now.getTime() - 200_000)
    pNext.value.nextAttemptAt = new Date(now.getTime() - 10_000)
    // pWithStaleSending: pending event with stale sendingAt still uses pending eligibility -> delay = 20s
    pWithStaleSending.value.occurredAt = new Date(now.getTime() - 80_000)
    pWithStaleSending.value.sendingAt = new Date(now.getTime() - 500_000)
    // sNormal: stuck event with sendingAt = now - 350s -> eligible = now - 50s -> delay = 50s
    await repo.claim({ publicId: sNormal.value.publicId, fromStatus: IOutboxEventStatus.PENDING, expectedVersion: 0 })
    const sRow = repo.items.find((r) => r.publicId === sNormal.value.publicId)!
    sRow.sendingAt = new Date(now.getTime() - 350_000)

    await new OutboxRecoveryService(makeBaseDeps(repo, { now: () => now })).runCycle()

    expect(mockRecoveryDelayObserve).toHaveBeenCalledWith({ class: 'pending' }, 40)
    expect(mockRecoveryDelayObserve).toHaveBeenCalledWith({ class: 'pending' }, 10)
    expect(mockRecoveryDelayObserve).toHaveBeenCalledWith({ class: 'pending' }, 20)
    expect(mockRecoveryDelayObserve).toHaveBeenCalledWith({ class: 'stuck' }, 50)

    // Stuck candidate with sendingAt=undefined (from custom stub) falls back to pending formula; future eligibility clamps to 0
    mockRecoveryDelayObserve.mockClear()
    const stuckNoSendingAt: IOutboxEvent = {
      id: 99,
      publicId: 'stuck-no-sending-at',
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      status: IOutboxEventStatus.SENDING,
      payload: {},
      attempts: 1,
      occurredAt: new Date(now.getTime() - 90_000),
      sendingAt: undefined,
      expiresAt: undefined,
      pendingRecipients: [],
    }
    const pendingFutureEligible: IOutboxEvent = {
      id: 100,
      publicId: 'pending-future',
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      status: IOutboxEventStatus.PENDING,
      payload: {},
      attempts: 0,
      occurredAt: new Date(now.getTime() - 10_000),
      sendingAt: undefined,
      expiresAt: undefined,
      pendingRecipients: [],
    }
    const stubRepo = {
      findPending: vi.fn().mockResolvedValue(ok([pendingFutureEligible])),
      findStuck: vi.fn().mockResolvedValue(ok([stuckNoSendingAt])),
    } as unknown as IOutboxRepository

    await new OutboxRecoveryService(makeBaseDeps(repo, { outboxRepository: stubRepo, now: () => now })).runCycle()
    expect(stubRepo.findPending).toHaveBeenCalledWith(OUTBOX_CONSTANTS.RECOVERY.INSPECT_LIMIT_PER_CLASS)
    expect(stubRepo.findStuck).toHaveBeenCalledWith(
      new Date(now.getTime() - OUTBOX_CONSTANTS.THRESHOLDS.STUCK_SENDING_MS),
      OUTBOX_CONSTANTS.RECOVERY.INSPECT_LIMIT_PER_CLASS,
    )
    expect(mockRecoveryDelayObserve).toHaveBeenCalledWith({ class: 'pending' }, 0)
    expect(mockRecoveryDelayObserve).toHaveBeenCalledWith({ class: 'stuck' }, 30)
  })

  it('publishes backlog metrics accurately, clamps negative ages to 0, and handles missing/failing getBacklogMetrics', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    const backlogSpy = vi.spyOn(repo, 'getBacklogMetrics').mockResolvedValueOnce(
      ok({
        oldestPendingOccurredAt: new Date(now.getTime() - 120_000),
        oldestDueAt: new Date(now.getTime() - 30_000),
        stuckSendingCount: 4,
      }),
    )

    await new OutboxRecoveryService(makeBaseDeps(repo, { now: () => now })).runCycle()
    expect(backlogSpy).toHaveBeenCalledExactlyOnceWith(now, OUTBOX_CONSTANTS.THRESHOLDS.STUCK_SENDING_MS)
    expect(mockOldestPendingAgeSet).toHaveBeenCalledExactlyOnceWith(120)
    expect(mockOldestDueAgeSet).toHaveBeenCalledExactlyOnceWith(30)
    expect(mockStuckSendingGaugeSet).toHaveBeenCalledExactlyOnceWith(4)

    // Null timestamp & future timestamp clamp to 0
    vi.clearAllMocks()
    backlogSpy.mockResolvedValueOnce(
      ok({
        oldestPendingOccurredAt: null,
        oldestDueAt: new Date(now.getTime() + 10_000),
        stuckSendingCount: 0,
      }),
    )
    await new OutboxRecoveryService(makeBaseDeps(repo, { now: () => now })).runCycle()
    expect(mockOldestPendingAgeSet).toHaveBeenCalledExactlyOnceWith(0)
    expect(mockOldestDueAgeSet).toHaveBeenCalledExactlyOnceWith(0)
    expect(mockStuckSendingGaugeSet).toHaveBeenCalledExactlyOnceWith(0)

    // Error from getBacklogMetrics does not update gauges
    vi.clearAllMocks()
    backlogSpy.mockResolvedValueOnce(err(new RecoveryTestError('metrics err')))
    await new OutboxRecoveryService(makeBaseDeps(repo, { now: () => now })).runCycle()
    expect(mockOldestPendingAgeSet).not.toHaveBeenCalled()
    expect(mockOldestDueAgeSet).not.toHaveBeenCalled()
    expect(mockStuckSendingGaugeSet).not.toHaveBeenCalled()

    // Repository without getBacklogMetrics succeeds cleanly
    vi.clearAllMocks()
    const minimalRepo = {
      findPending: vi.fn().mockResolvedValue(ok([])),
      findStuck: vi.fn().mockResolvedValue(ok([])),
    } as unknown as IOutboxRepository
    await new OutboxRecoveryService(makeBaseDeps(repo, { outboxRepository: minimalRepo, now: () => now })).runCycle()
    expect(mockOldestPendingAgeSet).not.toHaveBeenCalled()
  })

  it('logs and returns empty list on candidate fetch failure, and updates cursors accurately for partial, full-page, and zero-processed pages', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z')

    // 1. Fetch error logs exact object and message and processes nothing
    const dbErr = new RecoveryTestError('db query failed')
    vi.spyOn(repo, 'findPendingDue').mockResolvedValueOnce(err(dbErr))
    const depsErr = makeBaseDeps(repo, { now: () => now })
    const rErr = await new OutboxRecoveryService(depsErr).runCycle()
    expect(rErr.dispatchedPending).toBe(0)
    expect(logger.error).toHaveBeenCalledWith(
      { cls: 'pending', error: dbErr },
      'Falha ao consultar candidatos de recuperação da outbox',
    )
    expect(depsErr.processor.processEventWithOutcome).not.toHaveBeenCalled()

    // 2. Partial processing (3 items < 50, budget=1 -> processedCount=1) sets cursor to list[0].id
    const repoPartial = new InMemoryOutboxRepository()
    for (let i = 0; i < 3; i++) {
      const p = await repoPartial.create({
        status: IOutboxEventStatus.PENDING,
        type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
        payload: {},
      })
      if (!isOk(p)) throw new Error('setup')
      p.value.occurredAt = new Date(now.getTime() - 120_000)
      p.value.expiresAt = new Date(now.getTime() + 600_000)
    }
    const depsPartial = makeBaseDeps(repoPartial, { now: () => now })
    vi.mocked(depsPartial.queueInspector.inspectMailQueue).mockResolvedValueOnce({
      waitingCount: 250, // Tier 3: maxTotal=1
      oldestReadyAgeMs: 0,
      isPaused: false,
      healthy: true,
    })
    await new OutboxRecoveryService(depsPartial).runCycle()
    expect(depsPartial.cursorStore.set).toHaveBeenCalledWith('pending', repoPartial.items[0].id)

    // 3. Full page (list.length === 50 === INSPECT_LIMIT_PER_CLASS), all 50 processed (skipped as live) -> sets cursor to last item id (NOT undefined)
    const repoFull = new InMemoryOutboxRepository()
    for (let i = 0; i < OUTBOX_CONSTANTS.RECOVERY.INSPECT_LIMIT_PER_CLASS; i++) {
      const p = await repoFull.create({
        status: IOutboxEventStatus.PENDING,
        type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
        payload: {},
      })
      if (!isOk(p)) throw new Error('setup')
      p.value.occurredAt = new Date(now.getTime() - 120_000)
    }
    const depsFull = makeBaseDeps(repoFull, { now: () => now })
    vi.mocked(depsFull.queueInspector.hasLiveJob).mockResolvedValue('live')
    await new OutboxRecoveryService(depsFull).runCycle()
    expect(depsFull.cursorStore.set).toHaveBeenCalledWith(
      'pending',
      repoFull.items[OUTBOX_CONSTANTS.RECOVERY.INSPECT_LIMIT_PER_CLASS - 1].id,
    )

    // 4. Full page (50 items) with 0 processed (cycle budget immediately expired) -> does NOT call cursorStore.set for pending
    let monoTick = 0
    const depsZero = makeBaseDeps(repoFull, {
      now: () => now,
      monotonicMs: () => {
        const current = monoTick
        monoTick += OUTBOX_CONSTANTS.RECOVERY.CYCLE_BUDGET_MS
        return current
      },
    })
    await new OutboxRecoveryService(depsZero).runCycle()
    expect(depsZero.cursorStore.set).not.toHaveBeenCalledWith('pending', expect.anything())
    expect(depsZero.cursorStore.set).not.toHaveBeenCalledWith('pending', undefined)
  })
})
