import { describe, it, expect, vi, beforeEach } from 'vitest'
import { computeRecoveryBudget } from './outbox-recovery-backpressure'
import { OutboxRecoveryService, type OutboxRecoveryDeps } from './outbox-recovery'
import { InMemoryOutboxRepository } from '@infra/outbox/repositories/in-memory-outbox.repository'
import { IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { InMemoryMailChannelControlRepository } from '@infra/mail/repositories/in-memory-mail-channel-control.repository'
import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'
import { isOk } from '@common/utils/result'
import type { OutboxProcessor } from './outbox-processor'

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
    const service = new OutboxRecoveryService(deps)
    const report = await service.runCycle()

    expect(report.dispatchedPending).toBe(1)
    expect(report.dispatchedStuck).toBe(1)
    const calledIds = vi.mocked(deps.processor.processEventWithOutcome).mock.calls.map(([ev]) => ev.publicId)
    expect(calledIds).toEqual([p60.value.publicId, sExact.value.publicId])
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
    expect(vi.mocked(deps.processor.processEventWithOutcome)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(deps.processor.processEventWithOutcome).mock.calls[0][0].publicId).toBe(e2.value.publicId)
  })

  it('T06: inconclusive Redis / queue inspection admits zero events and leaves rows untouched', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    const e1 = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    if (!isOk(e1)) throw new Error('setup')
    repo.items[0].occurredAt = new Date(now.getTime() - 120_000)

    const deps = makeBaseDeps(repo, { now: () => now })
    vi.mocked(deps.queueInspector.hasLiveJob).mockResolvedValueOnce('unknown')

    const service = new OutboxRecoveryService(deps)
    const report = await service.runCycle()

    expect(report.dispatchedPending).toBe(0)
    expect(vi.mocked(deps.processor.processEventWithOutcome)).not.toHaveBeenCalled()
  })

  it('T15: reconciles DB deletion directly when SENDING event already has completed idempotency mark without re-sending', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    const e1 = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: {},
    })
    if (!isOk(e1)) throw new Error('setup')
    await repo.claim({ publicId: e1.value.publicId, fromStatus: IOutboxEventStatus.PENDING, expectedVersion: 0 })
    repo.items[0].sendingAt = new Date(now.getTime() - 360_000)

    const deps = makeBaseDeps(repo, { now: () => now })
    vi.mocked(deps.queueInspector.getIdempotencyStatus).mockResolvedValueOnce('completed')

    const service = new OutboxRecoveryService(deps)
    const report = await service.runCycle()

    expect(report.reconciledCompleted).toBe(1)
    expect(repo.items).toHaveLength(0)
    expect(vi.mocked(deps.processor.processEventWithOutcome)).not.toHaveBeenCalled()
  })

  it('Dual-Channel isolation: when brevo is paused, skips brevo-only PasswordReset but still recovers cloudflare-worker ChurchSearchLead', async () => {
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
    if (!isOk(pwd) || !isOk(church)) throw new Error('setup')
    repo.items[0].occurredAt = new Date(now.getTime() - 120_000)
    repo.items[1].occurredAt = new Date(now.getTime() - 120_000)

    const deps = makeBaseDeps(repo, { now: () => now, channelControl })
    const service = new OutboxRecoveryService(deps)
    const report = await service.runCycle()

    expect(report.skippedPausedChannel).toBe(1)
    expect(report.dispatchedPending).toBe(1)
    expect(vi.mocked(deps.processor.processEventWithOutcome).mock.calls[0][0].publicId).toBe(church.value.publicId)
  })

  it('handles processing idempotency, unknown queue reads, pacing busy->acquired, and pacing error gracefully', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    const e1 = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: { name: 'Ana', email: 'ana@example.com', decisaoPorCristo: false },
    })
    const e2 = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: { name: 'Bia', email: 'bia@example.com', decisaoPorCristo: false },
    })
    if (!isOk(e1) || !isOk(e2)) throw new Error('setup')
    await repo.claim({ publicId: e1.value.publicId, fromStatus: IOutboxEventStatus.PENDING, expectedVersion: 0 })
    repo.items[0].sendingAt = new Date(now.getTime() - 400_000)
    repo.items[1].occurredAt = new Date(now.getTime() - 120_000)

    const deps = makeBaseDeps(repo, { now: () => now })
    vi.mocked(deps.queueInspector.getIdempotencyStatus).mockResolvedValueOnce('processing')
    vi.mocked(deps.pacing.tryAcquireSlot).mockResolvedValueOnce('busy').mockResolvedValueOnce('acquired')

    const service = new OutboxRecoveryService(deps)
    const report = await service.runCycle()
    expect(report.skippedLive).toBe(1)
    expect(report.dispatchedPending).toBe(1)

    // Unknown hasLiveJob aborts cycle safely
    const deps2 = makeBaseDeps(repo, { now: () => now })
    vi.mocked(deps2.queueInspector.hasLiveJob).mockResolvedValueOnce('unknown')
    const r2 = await new OutboxRecoveryService(deps2).runCycle()
    expect(r2.admittedTotal).toBe(0)

    // Pacing error aborts admission cleanly
    const deps3 = makeBaseDeps(repo, { now: () => now })
    vi.mocked(deps3.pacing.tryAcquireSlot).mockResolvedValueOnce('error')
    const r3 = await new OutboxRecoveryService(deps3).runCycle()
    expect(r3.admittedTotal).toBe(0)
  })
})
