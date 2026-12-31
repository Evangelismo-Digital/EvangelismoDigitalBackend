import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'

export interface MailQueuePressureSnapshot {
  readonly waitingCount: number
  readonly oldestReadyAgeMs: number
  readonly isPaused: boolean
  readonly healthy: boolean
}

export interface RecoveryBudget {
  readonly pendingMax: number
  readonly stuckMax: number
  readonly priorityOnly: boolean
  readonly maxTotal: number
}

const ZERO_BUDGET: RecoveryBudget = { pendingMax: 0, stuckMax: 0, priorityOnly: false, maxTotal: 0 }

function tierFromCount(waitingCount: number): number {
  if (waitingCount <= 50) return 0
  if (waitingCount <= 100) return 1
  if (waitingCount <= 200) return 2
  return 3
}

function tierFromAge(oldestReadyAgeMs: number): number {
  if (oldestReadyAgeMs <= 30_000) return 0
  if (oldestReadyAgeMs <= 60_000) return 1
  if (oldestReadyAgeMs <= 120_000) return 2
  return 3
}

const TIER_BUDGETS: readonly RecoveryBudget[] = [
  {
    pendingMax: OUTBOX_CONSTANTS.RECOVERY.PENDING_LIMIT,
    stuckMax: OUTBOX_CONSTANTS.RECOVERY.STUCK_LIMIT,
    priorityOnly: false,
    maxTotal: OUTBOX_CONSTANTS.RECOVERY.PENDING_LIMIT + OUTBOX_CONSTANTS.RECOVERY.STUCK_LIMIT,
  },
  { pendingMax: 5, stuckMax: 5, priorityOnly: false, maxTotal: 10 },
  { pendingMax: 2, stuckMax: 2, priorityOnly: true, maxTotal: 2 },
  { pendingMax: 1, stuckMax: 1, priorityOnly: true, maxTotal: 1 },
]

/**
 * 5-tier backpressure matrix based on the most restrictive signal between
 * Mail Queue ready count (waiting + prioritized) and oldest ready job age.
 */
export function computeRecoveryBudget(snapshot: MailQueuePressureSnapshot): RecoveryBudget {
  if (!snapshot.healthy || snapshot.isPaused) return ZERO_BUDGET
  const tier = Math.max(tierFromCount(snapshot.waitingCount), tierFromAge(snapshot.oldestReadyAgeMs))
  return TIER_BUDGETS[tier] ?? ZERO_BUDGET
}
