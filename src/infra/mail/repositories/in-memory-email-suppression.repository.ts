import { ok, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import {
  type EmailSuppressionEntry,
  type IEmailSuppressionRepository,
  isComplaint,
  normalizeEmail,
  type SuppressionReason,
} from './email-suppression-repository.interface'

export class InMemoryEmailSuppressionRepository implements IEmailSuppressionRepository {
  private readonly entries = new Map<string, EmailSuppressionEntry>()

  findReason(email: string): Promise<Result<SuppressionReason | null, AppError>> {
    return Promise.resolve(ok(this.entries.get(normalizeEmail(email))?.reason ?? null))
  }

  upsertSuppression(address: string, reason: SuppressionReason): Promise<Result<void, AppError>> {
    const email = normalizeEmail(address)
    const current = this.entries.get(email)
    if (!current || !isComplaint(reason) || isComplaint(current.reason)) {
      this.entries.set(email, { email, reason, createdAt: current?.createdAt ?? new Date() })
    }
    return Promise.resolve(ok(undefined))
  }

  list(limit: number): Promise<Result<EmailSuppressionEntry[], AppError>> {
    return Promise.resolve(ok([...this.entries.values()].reverse().slice(0, limit)))
  }

  remove(email: string): Promise<Result<boolean, AppError>> {
    return Promise.resolve(ok(this.entries.delete(normalizeEmail(email))))
  }
}
