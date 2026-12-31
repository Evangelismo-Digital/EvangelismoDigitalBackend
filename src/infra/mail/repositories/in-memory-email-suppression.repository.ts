import { ok, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import type { IEmailSuppressionRepository, SuppressionReason } from './email-suppression-repository.interface'

export class InMemoryEmailSuppressionRepository implements IEmailSuppressionRepository {
  public readonly entries = new Map<string, { reason: SuppressionReason; sourceEventId?: string }>()

  isSuppressed(email: string): Promise<Result<boolean, AppError>> {
    return Promise.resolve(ok(this.entries.has(email.trim().toLowerCase())))
  }

  upsertSuppression(email: string, reason: SuppressionReason, sourceEventId?: string): Promise<Result<void, AppError>> {
    this.entries.set(email.trim().toLowerCase(), { reason, sourceEventId })
    return Promise.resolve(ok(undefined))
  }
}
