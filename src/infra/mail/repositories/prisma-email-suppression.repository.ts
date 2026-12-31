import { prisma } from '@infra/database/prisma'
import { err, ok, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import type { IEmailSuppressionRepository, SuppressionReason } from './email-suppression-repository.interface'

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

export class PrismaEmailSuppressionRepository implements IEmailSuppressionRepository {
  async isSuppressed(email: string): Promise<Result<boolean, AppError>> {
    try {
      const found = await prisma.emailSuppression.findUnique({
        where: { email: normalizeEmail(email) },
        select: { id: true },
      })
      return ok(found !== null)
    } catch (error) {
      return err(new DatabaseQueryError(error))
    }
  }

  async upsertSuppression(
    email: string,
    reason: SuppressionReason,
    sourceEventId?: string,
  ): Promise<Result<void, AppError>> {
    try {
      const normalized = normalizeEmail(email)
      await prisma.emailSuppression.upsert({
        where: { email: normalized },
        create: { email: normalized, reason, sourceEventId: sourceEventId ?? null },
        update: { reason, ...(sourceEventId ? { sourceEventId } : {}) },
      })
      return ok(undefined)
    } catch (error) {
      return err(new DatabaseQueryError(error))
    }
  }
}
