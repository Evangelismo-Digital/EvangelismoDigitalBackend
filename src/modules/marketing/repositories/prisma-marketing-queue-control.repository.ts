import { Prisma, PrismaClient } from '@prisma/client'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { ok, err, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { MarketingQueueControlRepository, QueueGate } from './marketing-queue-control-repository.interface'

const ROW = 'default'
const NOW = Prisma.sql`(clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)`

interface GateRow {
  byHandMs: number | null
  remainingMs: number | null
  reason: string | null
}

/** One row, changed only by single statements, so workers never overwrite each other. */
export class PrismaMarketingQueueControlRepository implements MarketingQueueControlRepository {
  private readonly errorMapper = new PrismaErrorMapper<AppError>({})

  constructor(private readonly prisma: PrismaClient) {}

  async gate(): Promise<Result<QueueGate, AppError>> {
    return this.run(async () => {
      const row = await this.read()
      return row ? toGate(row) : { open: true }
    })
  }

  async pausedByHandForMs(): Promise<Result<number, AppError>> {
    return this.run(async () => (await this.read())?.byHandMs ?? 0)
  }

  async pauseFor(ms: number, reason: string): Promise<Result<void, AppError>> {
    const until = Prisma.sql`${NOW} + ${ms} * interval '1 millisecond'`
    return this.run(async () => {
      // On conflict, only a pause ending later than the current one wins.
      await this.prisma.$executeRaw`
        INSERT INTO marketing_queue_control AS control (id, paused_until, pause_reason, updated_at)
        VALUES (${ROW}, ${until}, ${reason}, ${NOW})
        ON CONFLICT (id) DO UPDATE
           SET paused_until = EXCLUDED.paused_until, pause_reason = EXCLUDED.pause_reason, updated_at = ${NOW}
         WHERE control.paused_until IS NULL OR control.paused_until < EXCLUDED.paused_until`
    })
  }

  async liftAutomaticPause(): Promise<Result<void, AppError>> {
    return this.run(async () => {
      await this.prisma.$executeRaw`
        UPDATE marketing_queue_control
           SET paused_until = NULL, pause_reason = NULL, consecutive_failures = 0, updated_at = ${NOW}
         WHERE id = ${ROW}`
    })
  }

  async pauseByHand(): Promise<Result<void, AppError>> {
    return this.run(async () => {
      await this.prisma.$executeRaw`
        INSERT INTO marketing_queue_control AS control (id, manually_paused_at, updated_at)
        VALUES (${ROW}, ${NOW}, ${NOW})
        ON CONFLICT (id) DO UPDATE
           SET manually_paused_at = COALESCE(control.manually_paused_at, EXCLUDED.manually_paused_at),
               updated_at = ${NOW}`
    })
  }

  async resume(): Promise<Result<void, AppError>> {
    return this.run(async () => {
      await this.prisma.$executeRaw`
        UPDATE marketing_queue_control
           SET manually_paused_at = NULL, paused_until = NULL, pause_reason = NULL,
               consecutive_failures = 0, updated_at = ${NOW}
         WHERE id = ${ROW}`
    })
  }

  async recordFailure(): Promise<Result<number, AppError>> {
    return this.run(async () => {
      const [row] = await this.prisma.$queryRaw<{ failures: number }[]>`
        INSERT INTO marketing_queue_control AS control (id, consecutive_failures, updated_at)
        VALUES (${ROW}, 1, ${NOW})
        ON CONFLICT (id) DO UPDATE
           SET consecutive_failures = control.consecutive_failures + 1, updated_at = ${NOW}
        RETURNING consecutive_failures AS failures`
      return row.failures
    })
  }

  async recordSuccess(): Promise<Result<void, AppError>> {
    return this.run(async () => {
      await this.prisma.$executeRaw`
        UPDATE marketing_queue_control SET consecutive_failures = 0, updated_at = ${NOW}
         WHERE id = ${ROW} AND consecutive_failures > 0`
    })
  }

  private async read(): Promise<GateRow | undefined> {
    const [row] = await this.prisma.$queryRaw<GateRow[]>`
      SELECT (EXTRACT(EPOCH FROM ${NOW} - manually_paused_at) * 1000)::float8 AS "byHandMs",
             (EXTRACT(EPOCH FROM paused_until - ${NOW}) * 1000)::float8 AS "remainingMs",
             pause_reason AS reason
        FROM marketing_queue_control WHERE id = ${ROW}`
    return row
  }

  private async run<T>(operation: () => Promise<T>): Promise<Result<T, AppError>> {
    try {
      return ok(await operation())
    } catch (error) {
      return err(this.errorMapper.map(error))
    }
  }
}

function toGate({ byHandMs, remainingMs, reason }: GateRow): QueueGate {
  if (byHandMs !== null) return { open: false, reason: 'paused_by_hand', remainingMs: null }
  if (remainingMs === null || remainingMs <= 0) return { open: true }
  return { open: false, reason: reason ?? 'unknown', remainingMs }
}
