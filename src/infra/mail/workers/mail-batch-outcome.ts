import type { IMailJobData } from '@infra/mail/interfaces/mail-job-data.interface'
import type { MailChannel } from '@infra/mail/interfaces/mail-sender.interface'
import type { IOutboxRepository, IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { extractRetryAfterMs, isProviderQuotaError } from '@infra/mail/http-mail-helpers'
import { computeQuotaResumeAt, OUTBOX_ERROR_CODES } from '@infra/outbox/policies/outbox-retry-policy'
import { isErr } from '@common/utils/result'
import type { AppError } from '@common/errors/app-error'
import type { Result } from '@common/utils/result'

export interface RecipientSendAttempt {
  readonly email: IMailJobData
  readonly recipientKey: string
  readonly channel: MailChannel
  readonly kind: 'sent' | 'skipped' | 'quota_paused' | 'permanent' | 'transient'
  readonly error?: unknown
  readonly resumeAt?: Date
}

export interface BatchPartition {
  readonly succeeded: RecipientSendAttempt[]
  readonly quotaPaused: RecipientSendAttempt[]
  readonly permanent: RecipientSendAttempt[]
  readonly transient: RecipientSendAttempt[]
  readonly earliestResumeAt: Date | null
}

export function resolveRecipientKey(email: IMailJobData): string {
  return email.recipientKey ?? email.to
}

export function resolveMailChannel(email: IMailJobData): MailChannel {
  return email.channel ?? 'brevo'
}

export function classifySendFailure(
  email: IMailJobData,
  error: unknown,
  isPermanent: (err: unknown) => boolean,
  now: Date = new Date(),
): RecipientSendAttempt {
  const recipientKey = resolveRecipientKey(email)
  const channel = resolveMailChannel(email)

  if (isProviderQuotaError(error)) {
    const resumeAt = computeQuotaResumeAt(now, extractRetryAfterMs(error))
    return { email, recipientKey, channel, kind: 'quota_paused', error, resumeAt }
  }
  if (isPermanent(error)) {
    return { email, recipientKey, channel, kind: 'permanent', error }
  }
  return { email, recipientKey, channel, kind: 'transient', error }
}

function pickEarlierResume(current: Date | null, candidate: Date | undefined): Date | null {
  if (!candidate) return current
  return !current || candidate < current ? candidate : current
}

export function partitionBatchAttempts(attempts: readonly RecipientSendAttempt[]): BatchPartition {
  const succeeded: RecipientSendAttempt[] = []
  const quotaPaused: RecipientSendAttempt[] = []
  const permanent: RecipientSendAttempt[] = []
  const transient: RecipientSendAttempt[] = []
  let earliestResumeAt: Date | null = null

  const bucketByKind: Record<RecipientSendAttempt['kind'], RecipientSendAttempt[]> = {
    sent: succeeded,
    skipped: succeeded,
    quota_paused: quotaPaused,
    permanent,
    transient,
  }

  for (const item of attempts) {
    bucketByKind[item.kind].push(item)
    if (item.kind === 'quota_paused') {
      earliestResumeAt = pickEarlierResume(earliestResumeAt, item.resumeAt)
    }
  }

  return { succeeded, quotaPaused, permanent, transient, earliestResumeAt }
}

export async function deleteEventSafely(
  repo: IOutboxRepository,
  publicId: string,
  dispatchVersion?: number,
): Promise<Result<unknown, AppError>> {
  if (dispatchVersion !== undefined && repo.deleteByVersion) {
    return repo.deleteByVersion(publicId, dispatchVersion)
  }
  return repo.delete(publicId)
}

export async function markTerminalFailedSafely(
  repo: IOutboxRepository,
  params: {
    publicId: string
    dispatchVersion?: number
    fromStatus?: IOutboxEventStatus
    lastErrorCode: string
    permanentRecipientKeys?: string[]
    pendingRecipients?: string[]
  },
  fallbackStatus: IOutboxEventStatus,
): Promise<Result<unknown, AppError>> {
  if (repo.markTerminalFailed) {
    return repo.markTerminalFailed({
      publicId: params.publicId,
      expectedVersion: params.dispatchVersion,
      fromStatus: params.fromStatus,
      lastErrorCode: params.lastErrorCode,
      permanentRecipientKeys: params.permanentRecipientKeys,
      pendingRecipients: params.pendingRecipients,
    })
  }
  return repo.updateStatus(params.publicId, fallbackStatus)
}

export interface RevertToPendingParams {
  publicId: string
  dispatchVersion?: number
  nextAttemptAt: Date | null
  lastErrorCode?: string
  decrementAttempt?: boolean
  pendingRecipients?: string[]
  permanentRecipientKeys?: string[]
}

export async function revertToPendingSafely(
  repo: IOutboxRepository,
  params: RevertToPendingParams,
  fallbackStatus: IOutboxEventStatus,
): Promise<Result<unknown, AppError>> {
  if (params.dispatchVersion !== undefined && repo.revertSendingToPending) {
    return repo.revertSendingToPending({
      ...params,
      expectedVersion: params.dispatchVersion,
      lastErrorCode: params.lastErrorCode ?? OUTBOX_ERROR_CODES.TRANSIENT_RETRY,
    })
  }
  const result = await repo.updateStatus(params.publicId, fallbackStatus)
  if (isErr(result) || params.pendingRecipients === undefined) return result
  return repo.updatePendingRecipients(params.publicId, params.pendingRecipients)
}
