import ms from 'ms'
import { isErr } from '@common/utils/result'
import { logger } from '@infra/logger'
import type { AuthenticationAuditRepository } from '@modules/auth/repositories/authentication-audit-repository.interface'
import type { UsersRepository } from '@modules/users/repositories/users-repository.interface'

/** Six months at their longest (March to August), so a record is never erased early. */
const KEEP_LOGIN_RECORDS_MS = ms('184d')
const BATCH_SIZE = 1_000

/**
 * Daily cleanup of what signing in leaves behind: login records, which hold the
 * full address and browser of each attempt, and password-reset links nobody used.
 * A failure is thrown, so the maintenance worker retries and alerts.
 */
export class LoginDataRetention {
  constructor(
    private readonly audits: Pick<AuthenticationAuditRepository, 'deleteOlderThan'>,
    private readonly users: Pick<UsersRepository, 'clearExpiredResetTokens'>,
  ) {}

  async eraseOldLoginRecords(): Promise<void> {
    const cutoff = new Date(Date.now() - KEEP_LOGIN_RECORDS_MS)
    let total = 0
    let lastBatch = BATCH_SIZE

    while (lastBatch === BATCH_SIZE) {
      const deleted = await this.audits.deleteOlderThan(cutoff, BATCH_SIZE)
      if (isErr(deleted)) throw deleted.error

      lastBatch = deleted.value
      total += lastBatch
    }

    logger.info({ deleted: total }, 'Registros de login com mais de 6 meses apagados')
  }

  async clearExpiredResetLinks(): Promise<void> {
    const cleared = await this.users.clearExpiredResetTokens(new Date())
    if (isErr(cleared)) throw cleared.error

    logger.info({ cleared: cleared.value }, 'Links de redefinição de senha vencidos apagados')
  }
}
