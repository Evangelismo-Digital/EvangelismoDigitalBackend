import { prisma } from '@infra/database/prisma'
import { err, ok, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import {
  type EmailSuppressionEntry,
  type IEmailSuppressionRepository,
  isComplaint,
  normalizeEmail,
  type SuppressionReason,
} from './email-suppression-repository.interface'

export class PrismaEmailSuppressionRepository implements IEmailSuppressionRepository {
  async findReason(email: string): Promise<Result<SuppressionReason | null, AppError>> {
    return this.run(async () => {
      const found = await prisma.emailSuppression.findUnique({
        where: { email: normalizeEmail(email) },
        select: { reason: true },
      })
      return (found?.reason ?? null) as SuppressionReason | null
    })
  }

  async upsertSuppression(
    address: string,
    reason: SuppressionReason,
    sourceEventId?: string,
  ): Promise<Result<void, AppError>> {
    const email = normalizeEmail(address)

    return this.run(async () => {
      const created = await prisma.emailSuppression.createMany({
        data: { email, reason, sourceEventId: sourceEventId ?? null },
        skipDuplicates: true,
      })
      if (created.count === 1) return

      await prisma.emailSuppression.updateMany({
        where: { email, ...(isComplaint(reason) ? { reason: { in: ['SPAM', 'BLOCKED'] } } : {}) },
        data: { reason, ...(sourceEventId ? { sourceEventId } : {}) },
      })
    })
  }

  async list(limit: number): Promise<Result<EmailSuppressionEntry[], AppError>> {
    return this.run(async () => {
      const rows = await prisma.emailSuppression.findMany({
        select: { email: true, reason: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: limit,
      })
      return rows as EmailSuppressionEntry[]
    })
  }

  async remove(email: string): Promise<Result<boolean, AppError>> {
    return this.run(async () => {
      const { count } = await prisma.emailSuppression.deleteMany({ where: { email: normalizeEmail(email) } })
      return count === 1
    })
  }

  private async run<T>(query: () => Promise<T>): Promise<Result<T, AppError>> {
    try {
      return ok(await query())
    } catch (error) {
      return err(new DatabaseQueryError(error))
    }
  }
}
