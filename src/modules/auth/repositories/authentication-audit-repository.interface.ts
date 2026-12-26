import { AuthenticationAudit, AuthenticationStatus } from '@prisma/client'
import { Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'

export interface AuthenticationAuditInput {
  status: AuthenticationStatus
  userId?: number | null
  ipAddress?: string | null
  remotePort?: string | null
  userAgent?: string | null
  origin?: string | null
}

export interface AuthenticationAuditRepository {
  create(data: AuthenticationAuditInput): Promise<Result<AuthenticationAudit, AppError>>
  /** Deletes at most `batchSize` records created before `cutoff`, oldest first; answers how many. */
  deleteOlderThan(cutoff: Date, batchSize: number): Promise<Result<number, AppError>>
}
