import { isErr } from '@common/utils/result'
import { logger } from '@infra/logger'
import { captureError } from '@infra/sentry/capture'
import { collectMetricsMarketingQueuePause } from '@infra/metrics/marketing-metrics'
import type { MarketingQueueControlRepository } from '@modules/marketing/repositories/marketing-queue-control-repository.interface'

export const OUTAGE = 'outage'
/** These end by themselves; any other pause needs an operator. */
const SELF_HEALING = new Set([OUTAGE, 'throttled', 'quota_exceeded'])

/** Whether a pause for this reason lasts until someone fixes the credentials or the list. */
export function needsOperator(reason: string): boolean {
  return !SELF_HEALING.has(reason)
}

/** Closes the queue for everyone, and says so where operators look. */
export async function pauseMarketingQueue(
  control: MarketingQueueControlRepository,
  reason: string,
  pauseMs: number,
): Promise<void> {
  collectMetricsMarketingQueuePause?.inc({ reason })
  logger[needsOperator(reason) ? 'error' : 'warn'](
    { reason, pauseMs },
    'Fila de inscrições pausada (docs/constant-contact.md)',
  )

  const paused = await control.pauseFor(pauseMs, reason)
  if (isErr(paused)) captureError(paused.error, { reason })
}
