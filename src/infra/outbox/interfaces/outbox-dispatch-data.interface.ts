import { IMailJobData } from '@infra/mail/interfaces/mail-job-data.interface'

export interface IOutboxDispatchData {
  publicId: string
  email: IMailJobData
  /** The claim this job belongs to: a job of an older claim can never change the event. */
  dispatchVersion: number
  /** Outbox cycle of this claim (1..MAX_DISPATCH_ATTEMPTS). */
  attemptNumber: number
  /** ISO string (job data is serialised as JSON). Only on events that expire. */
  expiresAt?: string
}
