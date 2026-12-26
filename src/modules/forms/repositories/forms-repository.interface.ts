import { Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'

export interface IFormSubmissionInputData {
  name: string
  lastName: string
  email: string
  phone?: string
  decisaoPorCristo: boolean
  location?: string
  ipAddress?: string
  /** Raw, as received: only the exact boolean `true` opts in. */
  marketingOptIn?: unknown
}

/** What is stored: the box as a plain yes or no, dated by the repository when it is a yes. */
export type NewFormSubmission = Omit<IFormSubmissionInputData, 'marketingOptIn'> & { marketingOptIn: boolean }

export interface IFormSubmission {
  id: number
  publicId: string
  name: string
  lastName: string
  email: string
  phone?: string | null
  decisaoPorCristo: boolean
  location?: string | null
  ipAddress?: string | null
  marketingOptIn: boolean
  marketingOptInAt: Date | null
  createdAt: Date
  updatedAt: Date
}

export interface FormsRepository {
  create(data: NewFormSubmission): Promise<Result<IFormSubmission, AppError>>
  findByEmail(email: string): Promise<Result<IFormSubmission, AppError>>
  /** A later opt-in on a form already stored. Nothing else about the form changes. */
  recordMarketingOptIn(id: number): Promise<Result<void, AppError>>
}
