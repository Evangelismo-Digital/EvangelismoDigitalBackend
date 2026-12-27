import { isErr, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { logger } from '@infra/logger'
import { ConstantContactError, PAUSING_REASONS } from '@infra/providers/constant-contact/errors/constant-contact-error'
import { ACCOUNT_PAUSE_MS } from '@modules/marketing/domain/signup-retry-policy'
import {
  DueSignup,
  MarketingConsentRepository,
} from '@modules/marketing/repositories/marketing-consent-repository.interface'
import { MarketingQueueControlRepository } from '@modules/marketing/repositories/marketing-queue-control-repository.interface'
import { pauseMarketingQueue } from './pause-marketing-queue'

/** Jobs kept in Redis at most by the sweep; the rest of a backlog waits in Postgres. */
export const MAX_QUEUED = 200
const DAY = 24 * 60 * 60 * 1000
/** How long a finished signup is kept. After that the form and Constant Contact hold all there is to know. */
export const KEEP_FINISHED_MS = { SUCCEEDED: DAY, SUPERSEDED: DAY, DEAD: 30 * DAY }
const ERASE_BATCH = 1_000
const CREDENTIAL_PAUSES = new Set<string>(PAUSING_REASONS)

export interface RingDueDeps {
  consents: MarketingConsentRepository
  control: MarketingQueueControlRepository
  queue: {
    countWaiting(): Promise<number>
    ring(signup: DueSignup): Promise<boolean>
  }
}

export interface KeepMarketingQueueMovingDeps extends RingDueDeps {
  tokens: { renewAhead(): Promise<Result<void, ConstantContactError>> }
  queue: RingDueDeps['queue'] & { applyLimits(): Promise<void> }
}

/** Rings for signups anyone may take now, longest-waiting first, unless the queue is paused. */
export async function ringDueSignups({ consents, control, queue }: RingDueDeps): Promise<void> {
  if (!unwrap(await control.gate()).open) return

  const room = MAX_QUEUED - (await queue.countWaiting())
  if (room <= 0) return

  for (const signup of unwrap(await consents.findDue(room))) {
    // Redis is not answering: each further ring would only wait for its timeout.
    if (!(await queue.ring(signup))) return
  }
}

/** Erases finished signups in batches. Runs whether or not sync is on; waiting ones are never touched. */
export async function eraseFinishedSignups(consents: MarketingConsentRepository): Promise<void> {
  while (unwrap(await consents.eraseFinished(KEEP_FINISHED_MS, ERASE_BATCH)) === ERASE_BATCH);
}

/**
 * What the 5-minute sweep does for marketing: puts the shared limits back (a Redis
 * restart forgets them), renews the tokens ahead of time, and rings for signups
 * whose own ring was lost or whose worker died.
 */
export class KeepMarketingQueueMoving {
  constructor(private readonly deps: KeepMarketingQueueMovingDeps) {}

  async sweep(): Promise<void> {
    await this.renewTokens()
    await this.deps.queue.applyLimits()
    await this.ringDue()
  }

  ringDue(): Promise<void> {
    return ringDueSignups(this.deps)
  }

  private async renewTokens(): Promise<void> {
    const gate = unwrap(await this.deps.control.gate())
    // Already refused: asking again every 5 minutes would only get us throttled.
    if (!gate.open && CREDENTIAL_PAUSES.has(gate.reason)) return

    const renewed = await this.deps.tokens.renewAhead()
    if (!isErr(renewed)) return

    const { reason, pausesIntegration } = renewed.error
    if (pausesIntegration) {
      await pauseMarketingQueue(this.deps.control, reason, ACCOUNT_PAUSE_MS)
    } else {
      logger.warn({ reason }, 'Renovação antecipada do token adiada; a próxima varredura tenta de novo')
    }
  }
}

/** The maintenance job handles, retries and reports what is thrown here. */
function unwrap<T>(result: Result<T, AppError>): T {
  if (isErr(result)) throw result.error
  return result.value
}
