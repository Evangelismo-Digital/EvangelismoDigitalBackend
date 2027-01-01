/**
 * Loaded before `src/worker.ts` by the outage suite (`node --import`): every wait of
 * the queues runs 60 times faster, all by the same factor, so what expires before
 * what is still the same as in production.
 */
import { WORKER_CONSTANTS } from '../common/messages/constants/workers/workers'
import { OUTBOX_CONSTANTS } from '../common/messages/constants/outbox/outbox'

const FASTER = 60

function speedUp(waits: object, names: string[]): void {
  for (const name of names) {
    const value = Reflect.get(waits, name) as number
    Reflect.set(waits, name, value / FASTER)
  }
}

speedUp(WORKER_CONSTANTS.MAIL, ['LOCK_DURATION_MS', 'STALLED_INTERVAL_MS'])
speedUp(WORKER_CONSTANTS.OUTBOX_DISPATCH, ['LOCK_DURATION_MS', 'STALLED_INTERVAL_MS'])
speedUp(WORKER_CONSTANTS.OUTBOX_RECOVERY, ['LOCK_DURATION_MS', 'STALLED_INTERVAL_MS'])
speedUp(WORKER_CONSTANTS.QUEUE, ['BACKOFF_DELAY_MS'])
// Redis takes whole seconds only, so this one cannot go below 1.
Reflect.set(WORKER_CONSTANTS.IDEMPOTENCY_TTL, 'PROCESSING_SECONDS', 1)
speedUp(OUTBOX_CONSTANTS.THRESHOLDS, ['PENDING_MIN_AGE_MS', 'STUCK_SENDING_MS'])
speedUp(OUTBOX_CONSTANTS.RECOVERY, ['EVERY_MS', 'ADMISSION_SPACING_MS'])
OUTBOX_CONSTANTS.RECOVERY.RETRY_BASE_DELAYS_MS.forEach((delay, idx, arr) => {
  arr[idx] = delay / FASTER
})
