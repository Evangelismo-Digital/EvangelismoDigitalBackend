import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'
import { IOutboxEvent, IOutboxRepository } from '@infra/outbox/repositories/outbox-repository.interface'
import { IMailChannelControlRepository } from '@infra/mail/repositories/mail-channel-control-repository.interface'
import { isErr } from '@common/utils/result'
import { logger } from '@infra/logger'
import { OutboxProcessor } from './outbox-processor'
import { computeRecoveryBudget, MailQueuePressureSnapshot, RecoveryBudget } from './outbox-recovery-backpressure'
import { deleteEventSafely } from '@infra/mail/workers/mail-batch-outcome'
import {
  collectMetricsMailChannelPaused,
  collectMetricsOutboxOldestDueAge,
  collectMetricsOutboxOldestPendingAge,
  collectMetricsOutboxRecoveryCycleDuration,
  collectMetricsOutboxRecoveryDelay,
  collectMetricsOutboxRecoveryEvents,
  collectMetricsOutboxRecoveryLastSuccess,
  collectMetricsOutboxStuckSendingGauge,
} from '@infra/metrics/outbox-metrics'

export type RecoveryClass = 'pending' | 'stuck'

export interface OutboxQueueInspector {
  inspectMailQueue(): Promise<MailQueuePressureSnapshot>
  hasLiveJob(publicId: string): Promise<'live' | 'absent' | 'unknown'>
  getIdempotencyStatus(publicId: string): Promise<'completed' | 'processing' | 'none' | 'unknown'>
}

export interface OutboxRecoveryPacing {
  tryAcquireSlot(ttlMs: number): Promise<'acquired' | 'busy' | 'error'>
  sleep(ms: number): Promise<void>
}

export interface OutboxRecoveryCursorStore {
  get(cls: RecoveryClass): Promise<number | undefined>
  set(cls: RecoveryClass, lastId: number | undefined): Promise<void>
}

export interface OutboxRecoveryDeps {
  outboxRepository: IOutboxRepository
  processor: OutboxProcessor
  channelControl?: IMailChannelControlRepository
  queueInspector: OutboxQueueInspector
  pacing: OutboxRecoveryPacing
  cursorStore: OutboxRecoveryCursorStore
  now?: () => Date
  monotonicMs?: () => number
}

export interface OutboxRecoveryCycleReport {
  healthy: boolean
  dispatchedPending: number
  dispatchedStuck: number
  skippedLive: number
  skippedPausedChannel: number
  reconciledCompleted: number
  admittedTotal: number
}

function isBrevoOnlyEvent(event: IOutboxEvent): boolean {
  if (event.type === OUTBOX_EVENT_TYPES.PASSWORD_RESET_REQUESTED) return true
  if (event.type === OUTBOX_EVENT_TYPES.CHURCH_SEARCH_LEAD_CREATED) return false
  return event.pendingRecipients.length > 0 && event.pendingRecipients.every((k) => k === 'user')
}

function eligibilityTimeMs(event: IOutboxEvent, cls: RecoveryClass): number {
  if (cls === 'stuck' && event.sendingAt) {
    return event.sendingAt.getTime() + OUTBOX_CONSTANTS.THRESHOLDS.STUCK_SENDING_MS
  }
  const minPending = event.occurredAt.getTime() + OUTBOX_CONSTANTS.THRESHOLDS.PENDING_MIN_AGE_MS
  return Math.max(minPending, event.nextAttemptAt?.getTime() ?? 0)
}

interface AdmissionState {
  now: Date
  stuckBefore: Date
  brevoPaused: boolean
  startMono: number
  budget: RecoveryBudget
  pendingList: IOutboxEvent[]
  stuckList: IOutboxEvent[]
  pendingIdx: number
  stuckIdx: number
  turn: RecoveryClass
  report: OutboxRecoveryCycleReport
}

function ageSeconds(now: Date, timestamp: Date | null): number {
  return timestamp ? Math.max(0, (now.getTime() - timestamp.getTime()) / 1000) : 0
}

export class OutboxRecoveryService {
  private readonly nowFn: () => Date
  private readonly monotonicFn: () => number

  constructor(private readonly deps: OutboxRecoveryDeps) {
    this.nowFn = deps.now ?? (() => new Date())
    this.monotonicFn = deps.monotonicMs ?? (() => performance.now())
  }

  async runCycle(): Promise<OutboxRecoveryCycleReport> {
    const endTimer = collectMetricsOutboxRecoveryCycleDuration?.startTimer()
    const report: OutboxRecoveryCycleReport = {
      healthy: false,
      dispatchedPending: 0,
      dispatchedStuck: 0,
      skippedLive: 0,
      skippedPausedChannel: 0,
      reconciledCompleted: 0,
      admittedTotal: 0,
    }

    try {
      const now = this.nowFn()
      await this.publishBacklogMetrics(now)
      const brevoPaused = await this.isBrevoPaused(now)

      const snapshot = await this.deps.queueInspector.inspectMailQueue()
      const budget = computeRecoveryBudget(snapshot)
      if (!snapshot.healthy) return report

      report.healthy = true
      if (budget.maxTotal > 0) {
        await this.admitCandidates(now, budget, brevoPaused, report)
      }

      collectMetricsOutboxRecoveryLastSuccess?.set(now.getTime() / 1000)
      return report
    } finally {
      endTimer?.()
    }
  }

  private async admitCandidates(
    now: Date,
    initialBudget: RecoveryBudget,
    brevoPaused: boolean,
    report: OutboxRecoveryCycleReport,
  ): Promise<void> {
    const stuckBefore = new Date(now.getTime() - OUTBOX_CONSTANTS.THRESHOLDS.STUCK_SENDING_MS)
    const state: AdmissionState = {
      now,
      stuckBefore,
      brevoPaused,
      startMono: this.monotonicFn(),
      budget: initialBudget,
      pendingList: await this.fetchCandidates('pending', now, stuckBefore, initialBudget.priorityOnly),
      stuckList: await this.fetchCandidates('stuck', now, stuckBefore, initialBudget.priorityOnly),
      pendingIdx: 0,
      stuckIdx: 0,
      turn: 'pending',
      report,
    }

    await this.runAdmissionLoop(state)
    await this.updateCursor('pending', state.pendingList, state.pendingIdx)
    await this.updateCursor('stuck', state.stuckList, state.stuckIdx)
  }

  private async runAdmissionLoop(state: AdmissionState): Promise<void> {
    while (state.report.admittedTotal < state.budget.maxTotal && this.hasTimeRemaining(state.startMono)) {
      const next = this.pickNextCandidate(state)
      if (!next) return

      const keepGoing = await this.processCandidate(next.event, next.cls, state)
      if (!keepGoing) return

      const nextBudget = await this.refreshBudgetIfNeeded(state.report.admittedTotal, state.budget)
      Object.assign(state, { budget: nextBudget })
      if (nextBudget.maxTotal === 0) return
    }
  }

  private async refreshBudgetIfNeeded(admittedTotal: number, current: RecoveryBudget): Promise<RecoveryBudget> {
    if (admittedTotal === 0 || admittedTotal % OUTBOX_CONSTANTS.RECOVERY.PRESSURE_RECHECK_EVERY !== 0) return current
    const recheck = await this.deps.queueInspector.inspectMailQueue()
    return computeRecoveryBudget(recheck)
  }

  private pickNextCandidate(state: AdmissionState): { cls: RecoveryClass; event: IOutboxEvent } | null {
    const order: RecoveryClass[] = state.turn === 'pending' ? ['pending', 'stuck'] : ['stuck', 'pending']
    for (const cls of order) {
      const picked = this.tryPickClass(cls, state)
      if (picked) {
        state.turn = cls === 'pending' ? 'stuck' : 'pending'
        return { cls, event: picked }
      }
    }
    return null
  }

  private tryPickClass(cls: RecoveryClass, state: AdmissionState): IOutboxEvent | null {
    if (cls === 'pending') {
      if (state.pendingIdx >= state.pendingList.length || state.report.dispatchedPending >= state.budget.pendingMax) {
        return null
      }
      const event = state.pendingList[state.pendingIdx]
      state.pendingIdx += 1
      return event
    }
    if (state.stuckIdx >= state.stuckList.length || state.report.dispatchedStuck >= state.budget.stuckMax) {
      return null
    }
    const event = state.stuckList[state.stuckIdx]
    state.stuckIdx += 1
    return event
  }

  private async processCandidate(event: IOutboxEvent, cls: RecoveryClass, state: AdmissionState): Promise<boolean> {
    const preflight = await this.preflightCandidate(event, cls, state)
    if (preflight !== 'reclaim') return preflight === 'continue'

    if (!(await this.waitForPacingSlot(state.startMono))) return false

    const outcome = await this.deps.processor.processEventWithOutcome(
      event,
      cls === 'stuck' ? state.stuckBefore : undefined,
    )
    collectMetricsOutboxRecoveryEvents?.inc({ class: cls, outcome })

    if (outcome === 'dispatched') this.recordDispatched(cls, event, state)
    return true
  }

  private async preflightCandidate(
    event: IOutboxEvent,
    cls: RecoveryClass,
    state: AdmissionState,
  ): Promise<'reclaim' | 'continue' | 'abort'> {
    if (state.brevoPaused && isBrevoOnlyEvent(event)) {
      state.report.skippedPausedChannel += 1
      collectMetricsOutboxRecoveryEvents?.inc({ class: cls, outcome: 'deferred' })
      return 'continue'
    }
    const liveAction = await this.checkLiveJobState(event.publicId, cls, state.report)
    if (liveAction !== 'absent') return liveAction
    return cls === 'stuck' ? this.checkStuckIdempotency(event, state.report) : 'reclaim'
  }

  private async checkLiveJobState(
    publicId: string,
    cls: RecoveryClass,
    report: OutboxRecoveryCycleReport,
  ): Promise<'absent' | 'continue' | 'abort'> {
    const liveState = await this.deps.queueInspector.hasLiveJob(publicId)
    if (liveState === 'unknown') return 'abort'
    if (liveState === 'live') {
      report.skippedLive += 1
      collectMetricsOutboxRecoveryEvents?.inc({ class: cls, outcome: 'live' })
      return 'continue'
    }
    return 'absent'
  }

  private recordDispatched(cls: RecoveryClass, event: IOutboxEvent, state: AdmissionState): void {
    state.report.admittedTotal += 1
    if (cls === 'pending') state.report.dispatchedPending += 1
    else state.report.dispatchedStuck += 1
    const delaySeconds = Math.max(0, (state.now.getTime() - eligibilityTimeMs(event, cls)) / 1000)
    collectMetricsOutboxRecoveryDelay?.observe({ class: cls }, delaySeconds)
  }

  private async checkStuckIdempotency(
    event: IOutboxEvent,
    report: OutboxRecoveryCycleReport,
  ): Promise<'reclaim' | 'continue' | 'abort'> {
    const idem = await this.deps.queueInspector.getIdempotencyStatus(event.publicId)
    if (idem === 'unknown') return 'abort'
    if (idem === 'processing') {
      report.skippedLive += 1
      collectMetricsOutboxRecoveryEvents?.inc({ class: 'stuck', outcome: 'live' })
      return 'continue'
    }
    if (idem === 'completed') {
      await deleteEventSafely(this.deps.outboxRepository, event.publicId, event.dispatchVersion)
      report.reconciledCompleted += 1
      collectMetricsOutboxRecoveryEvents?.inc({ class: 'stuck', outcome: 'reconciled' })
      return 'continue'
    }
    return 'reclaim'
  }

  private async waitForPacingSlot(startMono: number): Promise<boolean> {
    const spacing = OUTBOX_CONSTANTS.RECOVERY.ADMISSION_SPACING_MS
    while (this.hasTimeRemaining(startMono)) {
      const slot = await this.deps.pacing.tryAcquireSlot(spacing)
      if (slot === 'acquired') return true
      if (slot === 'error') return false
      await this.deps.pacing.sleep(Math.min(spacing, 500))
    }
    return false
  }

  private hasTimeRemaining(startMono: number): boolean {
    return this.monotonicFn() - startMono < OUTBOX_CONSTANTS.RECOVERY.CYCLE_BUDGET_MS
  }

  private async fetchCandidates(
    cls: RecoveryClass,
    now: Date,
    stuckBefore: Date,
    onlyExpiring: boolean,
  ): Promise<IOutboxEvent[]> {
    const afterId = await this.deps.cursorStore.get(cls)
    const limit = OUTBOX_CONSTANTS.RECOVERY.INSPECT_LIMIT_PER_CLASS
    const res =
      cls === 'pending'
        ? await this.fetchPendingPage(now, limit, afterId, onlyExpiring)
        : await this.fetchStuckPage(stuckBefore, limit, afterId, onlyExpiring)

    if (isErr(res)) {
      logger.error({ cls, error: res.error }, 'Falha ao consultar candidatos de recuperação da outbox')
      return []
    }
    return res.value
  }

  private fetchPendingPage(now: Date, limit: number, afterId: number | undefined, onlyExpiring: boolean) {
    if (!this.deps.outboxRepository.findPendingDue) return this.deps.outboxRepository.findPending(limit)
    return this.deps.outboxRepository.findPendingDue({
      now,
      occurredBefore: new Date(now.getTime() - OUTBOX_CONSTANTS.THRESHOLDS.PENDING_MIN_AGE_MS),
      limit,
      afterId,
      onlyExpiring,
    })
  }

  private fetchStuckPage(stuckBefore: Date, limit: number, afterId: number | undefined, onlyExpiring: boolean) {
    if (!this.deps.outboxRepository.findStuckCursor) return this.deps.outboxRepository.findStuck(stuckBefore, limit)
    return this.deps.outboxRepository.findStuckCursor({ stuckBefore, limit, afterId, onlyExpiring })
  }

  private async updateCursor(cls: RecoveryClass, list: IOutboxEvent[], processedCount: number): Promise<void> {
    const limit = OUTBOX_CONSTANTS.RECOVERY.INSPECT_LIMIT_PER_CLASS
    if (list.length < limit && processedCount >= list.length) {
      await this.deps.cursorStore.set(cls, undefined)
      return
    }
    const lastProcessed = processedCount > 0 ? list[processedCount - 1] : undefined
    if (lastProcessed) {
      await this.deps.cursorStore.set(cls, lastProcessed.id)
    }
  }

  private async isBrevoPaused(now: Date): Promise<boolean> {
    if (!this.deps.channelControl) return false
    const res = await this.deps.channelControl.getChannelState('brevo', now)
    const paused = !isErr(res) && res.value.paused
    collectMetricsMailChannelPaused?.set({ channel: 'brevo' }, paused ? 1 : 0)
    return paused
  }

  private async publishBacklogMetrics(now: Date): Promise<void> {
    if (!this.deps.outboxRepository.getBacklogMetrics) return
    const res = await this.deps.outboxRepository.getBacklogMetrics(now, OUTBOX_CONSTANTS.THRESHOLDS.STUCK_SENDING_MS)
    if (isErr(res)) return

    collectMetricsOutboxOldestPendingAge?.set(ageSeconds(now, res.value.oldestPendingOccurredAt))
    collectMetricsOutboxOldestDueAge?.set(ageSeconds(now, res.value.oldestDueAt))
    collectMetricsOutboxStuckSendingGauge?.set(res.value.stuckSendingCount)
  }
}
