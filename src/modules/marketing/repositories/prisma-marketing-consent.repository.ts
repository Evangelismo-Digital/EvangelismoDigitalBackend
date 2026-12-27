import { Prisma } from '@prisma/client'
import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { ok, err, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import {
  ClaimResult,
  CreateMarketingConsentInput,
  DueSignup,
  FinalStatus,
  LeasedSignup,
  LEASE_MS,
  MarketingConsentRepository,
  MarketingConsentStatus,
  SignupSummary,
} from './marketing-consent-repository.interface'

/** Postgres's clock, in the timezone-less UTC that Prisma stores. */
const NOW = Prisma.sql`(clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)`
const milliseconds = (ms: Prisma.Sql | number) => Prisma.sql`${ms} * interval '1 millisecond'`

/** Waiting and due, or on a loan that was never returned: `next_attempt_at` covers both. */
const IS_DUE = Prisma.sql`status IN ('PENDING', 'PROCESSING') AND next_attempt_at <= ${NOW}`

const DUE_COLUMNS = Prisma.sql`public_id AS "publicId", next_attempt_at AS "nextAttemptAt"`

export class PrismaMarketingConsentRepository implements MarketingConsentRepository {
  // Every failure here is infrastructure: a DatabaseQueryError.
  private readonly errorMapper = new PrismaErrorMapper<AppError>({})

  constructor(private readonly dbContext: DatabaseContext) {}

  async create(input: CreateMarketingConsentInput): Promise<Result<DueSignup, AppError>> {
    return this.run(async (db) => {
      await db.$executeRaw`
        UPDATE marketing_consents
           SET status = 'SUPERSEDED', last_reason = 'newer_opt_in', finished_at = ${NOW}, updated_at = ${NOW}
         WHERE status = 'PENDING' AND email = ${input.email} AND list_id = ${input.listId}`

      return db.marketingConsent.create({ data: input, select: { publicId: true, nextAttemptAt: true } })
    })
  }

  async claim(publicId: string, crashWaitsMs: number[]): Promise<Result<ClaimResult, AppError>> {
    return this.run(async (db) => {
      // One conditional UPDATE: Postgres makes the second worker wait for the row,
      // then re-checks the condition, which no longer holds. SET reads the OLD
      // `attempts`, and Postgres arrays start at 1, hence `attempts + 1`.
      const lease = Prisma.sql`${NOW} + ${milliseconds(LEASE_MS)}`
      const crashWait = Prisma.sql`(${crashWaitsMs}::float8[])[LEAST(attempts + 1, ${crashWaitsMs.length})]`
      const claimed = await db.$queryRaw<LeasedSignup[]>`
        UPDATE marketing_consents
           SET status = 'PROCESSING', attempts = attempts + 1, lease_until = ${lease},
               next_attempt_at = ${lease} + ${milliseconds(crashWait)}, updated_at = ${NOW}
         WHERE public_id = ${publicId} AND ${IS_DUE}
        RETURNING public_id AS "publicId", lease_until AS lease, attempts AS tries, email,
                  first_name AS "firstName", last_name AS "lastName", list_id AS "listId",
                  consented_at AS "consentedAt"`
      const signup = claimed.at(0)
      if (signup) return { claimed: true, signup }

      const waiting = await db.marketingConsent.findFirst({
        where: { publicId, status: { in: ['PENDING', 'PROCESSING'] } },
        select: { nextAttemptAt: true },
      })
      return waiting
        ? { claimed: false, reason: 'not_due', nextAttemptAt: waiting.nextAttemptAt }
        : { claimed: false, reason: 'nothing_to_do' }
    })
  }

  async finish(
    { publicId, lease }: Pick<LeasedSignup, 'publicId' | 'lease'>,
    outcome: { status: FinalStatus; reason: string; httpStatus: number | null },
  ): Promise<Result<boolean, AppError>> {
    return this.run(async (db) => {
      const updated = await db.$executeRaw`
        UPDATE marketing_consents
           SET status = ${outcome.status}::"MarketingConsentStatus", last_reason = ${outcome.reason},
               last_http_status = ${outcome.httpStatus}, lease_until = NULL,
               finished_at = ${NOW}, updated_at = ${NOW}
         WHERE public_id = ${publicId} AND lease_until = ${lease}`
      return updated === 1
    })
  }

  async release(
    { publicId, lease }: Pick<LeasedSignup, 'publicId' | 'lease'>,
    wait: { delayMs: number; reason: string; httpStatus: number | null; countsAsTry: boolean },
  ): Promise<Result<DueSignup | null, AppError>> {
    return this.run(async (db) => {
      const released = await db.$queryRaw<DueSignup[]>`
        UPDATE marketing_consents
           SET status = 'PENDING', lease_until = NULL, attempts = attempts - ${wait.countsAsTry ? 0 : 1},
               next_attempt_at = ${NOW} + ${milliseconds(wait.delayMs)},
               last_reason = ${wait.reason}, last_http_status = ${wait.httpStatus}, updated_at = ${NOW}
         WHERE public_id = ${publicId} AND lease_until = ${lease}
        RETURNING ${DUE_COLUMNS}`
      return released.at(0) ?? null
    })
  }

  async findDue(limit: number): Promise<Result<DueSignup[], AppError>> {
    return this.run(
      (db) => db.$queryRaw<DueSignup[]>`
        SELECT ${DUE_COLUMNS} FROM marketing_consents WHERE ${IS_DUE} ORDER BY next_attempt_at LIMIT ${limit}`,
    )
  }

  async oldestDueMs(): Promise<Result<number, AppError>> {
    return this.run(async (db) => {
      const [row] = await db.$queryRaw<{ waited: number }[]>`
        SELECT COALESCE(EXTRACT(EPOCH FROM ${NOW} - MIN(next_attempt_at)) * 1000, 0)::float8 AS waited
          FROM marketing_consents WHERE ${IS_DUE}`
      return row.waited
    })
  }

  async list(filter: { status?: MarketingConsentStatus; limit: number }): Promise<Result<SignupSummary[], AppError>> {
    return this.run(async (db) => {
      const rows = await db.marketingConsent.findMany({
        where: { status: filter.status },
        orderBy: { id: 'asc' },
        take: filter.limit,
        select: {
          publicId: true,
          status: true,
          attempts: true,
          consentedAt: true,
          nextAttemptAt: true,
          lastReason: true,
          lastHttpStatus: true,
        },
      })
      return rows.map(({ attempts, ...row }) => ({ ...row, tries: attempts }))
    })
  }

  async revive(target: { publicId: string } | 'all_dead', limit: number): Promise<Result<DueSignup[], AppError>> {
    const which = target === 'all_dead' ? Prisma.empty : Prisma.sql`AND public_id = ${target.publicId}`
    return this.run(
      (db) => db.$queryRaw<DueSignup[]>`
        UPDATE marketing_consents
           SET status = 'PENDING', attempts = 0, next_attempt_at = ${NOW}, finished_at = NULL,
               last_reason = 'manual_retry', updated_at = ${NOW}
         WHERE id IN (SELECT id FROM marketing_consents WHERE status = 'DEAD' ${which} ORDER BY id LIMIT ${limit})
        RETURNING ${DUE_COLUMNS}`,
    )
  }

  async eraseFinished(keepMs: Record<FinalStatus, number>, limit: number): Promise<Result<number, AppError>> {
    const expired = Object.entries(keepMs).map(
      ([status, ms]) =>
        Prisma.sql`(status = ${status}::"MarketingConsentStatus" AND finished_at < ${NOW} - ${milliseconds(ms)})`,
    )
    return this.run(
      (db) => db.$executeRaw`
        DELETE FROM marketing_consents
         WHERE id IN (SELECT id FROM marketing_consents WHERE ${Prisma.join(expired, ' OR ')} ORDER BY id LIMIT ${limit})`,
    )
  }

  private async run<T>(operation: (db: DatabaseContext['client']) => Promise<T>): Promise<Result<T, AppError>> {
    try {
      return ok(await operation(this.dbContext.client))
    } catch (error) {
      return err(this.errorMapper.map(error))
    }
  }
}
