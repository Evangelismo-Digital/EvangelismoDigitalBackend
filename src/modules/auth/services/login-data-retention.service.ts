import ms from 'ms'
import { isErr } from '@common/utils/result'
import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { logger } from '@infra/logger'
import type { AuthenticationAuditRepository } from '@modules/auth/repositories/authentication-audit-repository.interface'
import type { UsersRepository } from '@modules/users/repositories/users-repository.interface'

/** Six months at their longest (March to August), so a record is never erased early. */
const KEEP_LOGIN_RECORDS_MS = ms('184d')
const BATCH_SIZE = OUTBOX_CONSTANTS.RETENTION.BATCH_SIZE
const BUDGET_MS = OUTBOX_CONSTANTS.RETENTION.BUDGET_MS

export interface LoginRetentionRuntimeOptions {
  budgetMs?: number
  pauseMs?: number
  monotonicMs?: () => number
  sleepFn?: (delayMs: number) => Promise<void>
}

/**
 * Daily bounded incremental cleanup of authentication audit records (500 rows/batch,
 * 60s execution budget, brief pause between batches) and expired password-reset links.
 */
export class LoginDataRetention {
  constructor(
    private readonly audits: Pick<AuthenticationAuditRepository, 'deleteOlderThan'>,
    private readonly users: Pick<UsersRepository, 'clearExpiredResetTokens'>,
    private readonly runtime: LoginRetentionRuntimeOptions = {},
  ) {}

  private resolveLoopControls() {
    return {
      monotonic: this.runtime.monotonicMs ?? (() => performance.now()),
      budgetMs: this.runtime.budgetMs ?? BUDGET_MS,
      pauseMs: this.runtime.pauseMs ?? 0,
      sleepFn: this.runtime.sleepFn ?? ((delay: number) => new Promise<void>((r) => setTimeout(r, delay))),
    }
  }

  private async pauseIfAllowed(
    lastBatch: number,
    pauseMs: number,
    elapsedMs: number,
    budgetMs: number,
    sleepFn: (delayMs: number) => Promise<void>,
  ): Promise<void> {
    if (lastBatch === BATCH_SIZE && pauseMs > 0 && elapsedMs < budgetMs) {
      await sleepFn(pauseMs)
    }
  }

  /** `completed` only when no old record is left. */
  async eraseOldLoginRecords(): Promise<{ completed: boolean }> {
    const cutoff = new Date(Date.now() - KEEP_LOGIN_RECORDS_MS)
    const { monotonic, budgetMs, pauseMs, sleepFn } = this.resolveLoopControls()
    const startedAt = monotonic()

    let total = 0
    let lastBatch: number = BATCH_SIZE

    while (lastBatch === BATCH_SIZE && (total === 0 || monotonic() - startedAt < budgetMs)) {
      const deleted = await this.audits.deleteOlderThan(cutoff, BATCH_SIZE)
      if (isErr(deleted)) throw deleted.error

      lastBatch = deleted.value
      total += lastBatch
      await this.pauseIfAllowed(lastBatch, pauseMs, monotonic() - startedAt, budgetMs, sleepFn)
    }

    logger.info({ deleted: total }, 'Registros de login com mais de 6 meses apagados')
    return { completed: lastBatch < BATCH_SIZE }
  }

  async clearExpiredResetLinks(): Promise<void> {
    const cleared = await this.users.clearExpiredResetTokens(new Date())
    if (isErr(cleared)) throw cleared.error

    logger.info({ cleared: cleared.value }, 'Links de redefinição de senha vencidos apagados')
  }
}
