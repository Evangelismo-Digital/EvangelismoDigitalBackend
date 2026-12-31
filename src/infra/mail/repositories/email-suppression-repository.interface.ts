import { Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'

export type SuppressionReason = 'HARD_BOUNCE' | 'SPAM' | 'BLOCKED' | 'INVALID_EMAIL'

export interface IEmailSuppressionRepository {
  isSuppressed(email: string): Promise<Result<boolean, AppError>>
  upsertSuppression(email: string, reason: SuppressionReason, sourceEventId?: string): Promise<Result<void, AppError>>
}
