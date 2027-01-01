import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { channelOfEventType } from '@infra/outbox/interfaces/outbox-event-input'
import type { IOutboxEvent, IOutboxRepository } from '@infra/outbox/repositories/outbox-repository.interface'
import type {
  IMailChannelControlRepository,
  MailChannelState,
} from '@infra/mail/repositories/mail-channel-control-repository.interface'
import { MAIL_CHANNELS, type MailChannel } from '@infra/mail/interfaces/mail-sender.interface'
import type { AppError } from '@common/errors/app-error'
import { isErr, type Result } from '@common/utils/result'
import { logger } from '@infra/logger'
import { OutboxProcessor } from './outbox-processor'
import { computeRecoveryBudget, MailQueuePressureSnapshot, RecoveryBudget } from './outbox-recovery-backpressure'
import { CandidateQueue, type RecoveryClass, type RecoveryCursorKey } from './outbox-recovery-candidates'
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

const { RECOVERY, THRESHOLDS } = OUTBOX_CONSTANTS
const PAUSE_REASONS = ['QUOTA_EXCEEDED', 'CREDENTIALS_REFUSED'] as const

/** Every method throws when Redis does not answer. */
export interface OutboxQueueInspector {
  inspectMailQueue(): Promise<MailQueuePressureSnapshot>
  hasLiveJob(publicId: string): Promise<boolean>
  getSendStatus(publicId: string): Promise<'completed' | 'processing' | 'none'>
}

export interface OutboxRecoveryPacing {
  /** `false` = another dispatch happened less than `ttlMs` ago. Throws when Redis does not answer. */
  tryAcquireSlot(ttlMs: number): Promise<boolean>
  sleep(ms: number): Promise<void>
}

/** Losing a cursor only changes the order of the next cycle, so these never throw. */
export interface OutboxRecoveryCursorStore {
  get(key: RecoveryCursorKey): Promise<number | undefined>
  set(key: RecoveryCursorKey, lastId: number | undefined): Promise<void>
}

export interface OutboxRecoveryDeps {
  outboxRepository: IOutboxRepository
  processor: Pick<OutboxProcessor, 'processEvent'>
  channelControl: IMailChannelControlRepository
  queueInspector: OutboxQueueInspector
  pacing: OutboxRecoveryPacing
  cursorStore: OutboxRecoveryCursorStore
  now?: () => Date
  monotonicMs?: () => number
}

export interface OutboxRecoveryCycleReport {
  /** Everything the cycle set out to read and do was done. Only then does it count as a success. */
  healthy: boolean
  dispatchedPending: number
  dispatchedStuck: number
  skippedLive: number
  skippedPausedChannel: number
  reconciledCompleted: number
}

interface Cycle {
  readonly now: Date
  readonly stuckBefore: Date
  readonly startedAt: number
  readonly report: OutboxRecoveryCycleReport
  readonly queues: Record<RecoveryClass, CandidateQueue>
  /** How many waiting e-mails each channel may still get in this cycle. */
  readonly allowance: Map<MailChannel, number>
  readonly signal: AbortSignal | undefined
  budget: RecoveryBudget
  turn: RecoveryClass
}

function unwrap<T>(result: Result<T, AppError>): T {
  if (isErr(result)) throw result.error
  return result.value
}

const other = (cls: RecoveryClass): RecoveryClass => (cls === 'pending' ? 'stuck' : 'pending')
const totalDispatched = ({ dispatchedPending, dispatchedStuck }: OutboxRecoveryCycleReport) =>
  dispatchedPending + dispatchedStuck

function ageSeconds(now: Date, since: Date | null): number {
  return since ? Math.max(0, (now.getTime() - since.getTime()) / 1_000) : 0
}

function eligibleSince(event: IOutboxEvent, cls: RecoveryClass): Date {
  if (cls === 'stuck' && event.sendingAt) {
    return new Date(event.sendingAt.getTime() + THRESHOLDS.STUCK_SENDING_MS)
  }
  const oldEnough = event.occurredAt.getTime() + THRESHOLDS.PENDING_MIN_AGE_MS
  return new Date(Math.max(oldEnough, event.nextAttemptAt?.getTime() ?? 0))
}

function recordSuccess(report: OutboxRecoveryCycleReport, now: Date): void {
  report.healthy = true
  collectMetricsOutboxRecoveryLastSuccess?.set(now.getTime() / 1_000)
}

function countEvent(cls: RecoveryClass, outcome: string): void {
  collectMetricsOutboxRecoveryEvents?.inc({ class: cls, outcome })
}

/** Both reasons, always: a gauge that is not written again would keep the old one paused. */
function publishPause(channel: MailChannel, state: MailChannelState): void {
  const reason = state.status === 'paused' ? state.reason : null
  for (const known of PAUSE_REASONS) {
    collectMetricsMailChannelPaused?.set({ channel, reason: known }, known === reason ? 1 : 0)
  }
}

/** A paused channel gets nothing; one whose probe is due gets the single e-mail that finds out. */
function allowanceOf(state: MailChannelState): number {
  if (state.status === 'open') return Number.POSITIVE_INFINITY
  return state.probeDue ? 1 : 0
}

/**
 * The safety net of the outbox, every 30 s: dispatches what no worker picked up (Redis was
 * down, a wait is over) and what stopped halfway (a worker died). It goes slowly on
 * purpose, and slower the fuller the mail queue is, so a backlog never delays new e-mails.
 */
export class OutboxRecoveryService {
  private readonly nowFn: () => Date
  private readonly monotonicFn: () => number
  /** Alternates between cycles: with room for a single e-mail, neither class waits forever. */
  private firstTurn: RecoveryClass = 'pending'

  constructor(private readonly deps: OutboxRecoveryDeps) {
    this.nowFn = deps.now ?? (() => new Date())
    this.monotonicFn = deps.monotonicMs ?? (() => performance.now())
  }

  /** `signal` stops the cycle between two e-mails, so the worker can shut down in time. */
  async runCycle(signal?: AbortSignal): Promise<OutboxRecoveryCycleReport> {
    const stopTimer = collectMetricsOutboxRecoveryCycleDuration?.startTimer()
    const report: OutboxRecoveryCycleReport = {
      healthy: false,
      dispatchedPending: 0,
      dispatchedStuck: 0,
      skippedLive: 0,
      skippedPausedChannel: 0,
      reconciledCompleted: 0,
    }

    try {
      const now = this.nowFn()
      await this.recover(now, report, signal)
      if (!signal?.aborted) recordSuccess(report, now)
    } catch (err) {
      // Not rethrown: the next cycle starts in 30 s, and the alert watches the last success.
      logger.error({ err }, 'Ciclo de recuperação da outbox interrompido por falha')
    } finally {
      stopTimer?.()
    }
    return report
  }

  private async recover(now: Date, report: OutboxRecoveryCycleReport, signal?: AbortSignal): Promise<void> {
    await this.publishBacklog(now)
    const allowance = await this.readChannels(now)
    const budget = computeRecoveryBudget(await this.deps.queueInspector.inspectMailQueue())
    if (budget.maxTotal === 0) return

    const stuckBefore = new Date(now.getTime() - THRESHOLDS.STUCK_SENDING_MS)
    const queues = {
      pending: await this.loadPending(now, budget.priorityOnly),
      stuck: await this.loadStuck(stuckBefore, budget.priorityOnly),
    }
    const startedAt = this.monotonicFn()
    const cycle: Cycle = {
      now,
      stuckBefore,
      startedAt,
      report,
      queues,
      allowance,
      signal,
      budget,
      turn: this.firstTurn,
    }
    this.firstTurn = other(this.firstTurn)

    try {
      await this.dispatchCandidates(cycle)
    } finally {
      await queues.pending.saveCursor(this.deps.cursorStore)
      await queues.stuck.saveCursor(this.deps.cursorStore)
    }
  }

  private async dispatchCandidates(cycle: Cycle): Promise<void> {
    let goOn = true
    while (goOn && this.mayContinue(cycle)) goOn = await this.dispatchNext(cycle)
  }

  /** `false` = the cycle is over: no candidate, no time or no room left. */
  private async dispatchNext(cycle: Cycle): Promise<boolean> {
    const cls = this.nextClass(cycle)
    const event = cls && cycle.queues[cls].peek()
    if (!cls || !event) return false

    cycle.turn = other(cls)
    const before = totalDispatched(cycle.report)
    if (!(await this.handle(event, cls, cycle))) return false
    // Only now: a candidate the cycle never got to is the first of the next one.
    cycle.queues[cls].advance()
    return totalDispatched(cycle.report) === before || this.stillHasRoom(cycle)
  }

  private mayContinue({ signal, startedAt, report, budget }: Cycle): boolean {
    return !signal?.aborted && this.hasTime(startedAt) && totalDispatched(report) < budget.maxTotal
  }

  private hasTime(startedAt: number): boolean {
    return this.monotonicFn() - startedAt < RECOVERY.CYCLE_BUDGET_MS
  }

  private nextClass({ turn, queues, report, budget }: Cycle): RecoveryClass | undefined {
    const hasRoom: Record<RecoveryClass, boolean> = {
      pending: report.dispatchedPending < budget.pendingMax,
      stuck: report.dispatchedStuck < budget.stuckMax,
    }
    return [turn, other(turn)].find((cls) => hasRoom[cls] && queues[cls].peek() !== undefined)
  }

  /** Looks at the mail queue again every few dispatches: it may be filling up. */
  private async stillHasRoom(cycle: Cycle): Promise<boolean> {
    if (totalDispatched(cycle.report) % RECOVERY.PRESSURE_RECHECK_EVERY !== 0) return true

    const budget = computeRecoveryBudget(await this.deps.queueInspector.inspectMailQueue())
    // The candidates at hand were not chosen for a queue this full.
    if (budget.priorityOnly !== cycle.budget.priorityOnly) return false
    cycle.budget = budget
    return true
  }

  /** `false` = out of time before this event's turn came. */
  private async handle(event: IOutboxEvent, cls: RecoveryClass, cycle: Cycle): Promise<boolean> {
    if (await this.skip(event, cls, cycle)) return true
    if (!(await this.waitForSlot(cycle))) return false

    const outcome = await this.deps.processor.processEvent(event, cls === 'stuck' ? cycle.stuckBefore : undefined)
    countEvent(cls, outcome)
    if (outcome === 'dispatched') this.recordDispatched(event, cls, cycle)
    return true
  }

  private async skip(event: IOutboxEvent, cls: RecoveryClass, cycle: Cycle): Promise<boolean> {
    if (cls === 'pending' && this.isChannelClosed(event, cycle)) {
      cycle.report.skippedPausedChannel += 1
      countEvent(cls, 'channel_paused')
      return true
    }
    if (await this.isBeingHandled(event, cls)) {
      cycle.report.skippedLive += 1
      countEvent(cls, 'live')
      return true
    }
    return cls === 'stuck' && (await this.eraseIfSent(event, cycle.report))
  }

  private isChannelClosed({ type }: IOutboxEvent, { allowance }: Cycle): boolean {
    const channel = channelOfEventType(type)
    return channel !== undefined && allowance.get(channel) === 0
  }

  private async isBeingHandled({ publicId }: IOutboxEvent, cls: RecoveryClass): Promise<boolean> {
    if (await this.deps.queueInspector.hasLiveJob(publicId)) return true
    return cls === 'stuck' && (await this.deps.queueInspector.getSendStatus(publicId)) === 'processing'
  }

  /** The e-mail went out and the worker died before erasing its event. */
  private async eraseIfSent(event: IOutboxEvent, report: OutboxRecoveryCycleReport): Promise<boolean> {
    if ((await this.deps.queueInspector.getSendStatus(event.publicId)) !== 'completed') return false

    unwrap(await this.deps.outboxRepository.deleteByVersion(event.publicId, event.dispatchVersion))
    report.reconciledCompleted += 1
    countEvent('stuck', 'reconciled')
    return true
  }

  private async waitForSlot({ startedAt, signal }: Cycle): Promise<boolean> {
    const spacing = RECOVERY.ADMISSION_SPACING_MS
    while (this.hasTime(startedAt) && !signal?.aborted) {
      if (await this.deps.pacing.tryAcquireSlot(spacing)) return true
      await this.deps.pacing.sleep(Math.min(spacing, 500))
    }
    return false
  }

  private recordDispatched(event: IOutboxEvent, cls: RecoveryClass, { report, allowance, now }: Cycle): void {
    if (cls === 'pending') report.dispatchedPending += 1
    else report.dispatchedStuck += 1

    const channel = channelOfEventType(event.type)
    const left = channel && allowance.get(channel)
    if (channel && left) allowance.set(channel, left - 1)
    collectMetricsOutboxRecoveryDelay?.observe({ class: cls }, ageSeconds(now, eligibleSince(event, cls)))
  }

  private async loadPending(now: Date, onlyExpiring: boolean): Promise<CandidateQueue> {
    const occurredBefore = new Date(now.getTime() - THRESHOLDS.PENDING_MIN_AGE_MS)
    return CandidateQueue.load('pending', onlyExpiring, this.deps.cursorStore, async (page) =>
      unwrap(await this.deps.outboxRepository.findPendingDue({ now, occurredBefore, ...page })),
    )
  }

  private async loadStuck(stuckBefore: Date, onlyExpiring: boolean): Promise<CandidateQueue> {
    return CandidateQueue.load('stuck', onlyExpiring, this.deps.cursorStore, async (page) =>
      unwrap(await this.deps.outboxRepository.findStuck({ stuckBefore, ...page })),
    )
  }

  private async readChannels(now: Date): Promise<Map<MailChannel, number>> {
    const allowance = new Map<MailChannel, number>()
    for (const channel of MAIL_CHANNELS) {
      const state = unwrap(await this.deps.channelControl.getChannelState(channel, now))
      publishPause(channel, state)
      allowance.set(channel, allowanceOf(state))
    }
    return allowance
  }

  private async publishBacklog(now: Date): Promise<void> {
    const backlog = unwrap(await this.deps.outboxRepository.getBacklogMetrics(now, THRESHOLDS.STUCK_SENDING_MS))
    collectMetricsOutboxOldestPendingAge?.set(ageSeconds(now, backlog.oldestPendingOccurredAt))
    collectMetricsOutboxOldestDueAge?.set(ageSeconds(now, backlog.oldestDueAt))
    collectMetricsOutboxStuckSendingGauge?.set(backlog.stuckSendingCount)
  }
}
