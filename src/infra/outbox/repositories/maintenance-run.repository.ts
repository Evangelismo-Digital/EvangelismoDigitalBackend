import { AppError } from '@common/errors/app-error'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { err, ok, Result } from '@common/utils/result'
import { prisma } from '@infra/database/prisma'

/** When each scheduled cleanup last finished. In Postgres because Redis and the metrics forget it. */
export interface IMaintenanceRunRepository {
  recordCompletion(phase: string, at: Date): Promise<Result<void, AppError>>
  /** A phase that never finished is not in the map. */
  lastCompletions(): Promise<Result<ReadonlyMap<string, Date>, AppError>>
}

export class PrismaMaintenanceRunRepository implements IMaintenanceRunRepository {
  async recordCompletion(phase: string, at: Date): Promise<Result<void, AppError>> {
    try {
      await prisma.maintenanceRun.upsert({
        where: { phase },
        create: { phase, lastCompletedAt: at },
        update: { lastCompletedAt: at },
      })
      return ok(undefined)
    } catch (error) {
      return err(new DatabaseQueryError(error))
    }
  }

  async lastCompletions(): Promise<Result<ReadonlyMap<string, Date>, AppError>> {
    try {
      const runs = await prisma.maintenanceRun.findMany()
      return ok(new Map(runs.map(({ phase, lastCompletedAt }) => [phase, lastCompletedAt])))
    } catch (error) {
      return err(new DatabaseQueryError(error))
    }
  }
}
