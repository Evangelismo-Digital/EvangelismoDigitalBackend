import { IMailJobData } from '@infra/mail/interfaces/mail-job-data.interface'

export interface IOutboxDispatchData {
  publicId: string
  emails: IMailJobData[]
  /** Monotonic claim version so stale callbacks can never overwrite a newer claim. */
  dispatchVersion?: number
  /** Outbox cycle number (1..MAX_DISPATCH_ATTEMPTS) of this claim. */
  attemptNumber?: number
  /** ISO string (dados de job são serializados como JSON). Presente apenas em eventos expiráveis. */
  expiresAt?: string
}
