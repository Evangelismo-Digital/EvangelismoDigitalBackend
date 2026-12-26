import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { AuthenticationAudit } from '@prisma/client'
import {
  AuthenticationAuditInput,
  AuthenticationAuditRepository,
} from '@modules/auth/repositories/authentication-audit-repository.interface'
import { Result, ok, err } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'

export class PrismaAuthenticationAuditRepository implements AuthenticationAuditRepository {
  constructor(private readonly dbContext: DatabaseContext = new DatabaseContext()) {}

  async create(data: AuthenticationAuditInput): Promise<Result<AuthenticationAudit, AppError>> {
    try {
      const audit = await this.dbContext.client.authenticationAudit.create({ data: toAuditRow(data) })
      return ok(audit)
    } catch (error) {
      return err(new DatabaseQueryError(error))
    }
  }

  async deleteOlderThan(cutoff: Date, batchSize: number): Promise<Result<number, AppError>> {
    try {
      // `deleteMany` takes no limit: a batch of ids bounds how long each statement locks.
      const old = await this.dbContext.client.authenticationAudit.findMany({
        where: { createdAt: { lt: cutoff } },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
        take: batchSize,
      })
      const { count } = await this.dbContext.client.authenticationAudit.deleteMany({
        where: { id: { in: old.map(({ id }) => id) } },
      })

      return ok(count)
    } catch (error) {
      return err(new DatabaseQueryError(error))
    }
  }
}

/** Every optional field is stored as an explicit NULL rather than left absent. */
function toAuditRow(data: AuthenticationAuditInput) {
  return {
    status: data.status,
    userId: data.userId ?? null,
    ipAddress: data.ipAddress ?? null,
    remotePort: data.remotePort ?? null,
    userAgent: data.userAgent ?? null,
    origin: data.origin ?? null,
  }
}
