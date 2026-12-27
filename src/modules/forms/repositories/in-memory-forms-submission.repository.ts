import {
  FormsRepository,
  IFormSubmission,
  NewFormSubmission,
} from '@modules/forms/repositories/forms-repository.interface'
import { Result, ok, err } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { religiousDataConsentProof } from '@modules/forms/constants/religious-data-consent'
import { FormNotFoundError } from '@modules/forms/errors/form-not-found-error'
import { randomUUID } from 'node:crypto'

export class InMemoryFormsSubmissionRepository implements FormsRepository {
  public items: IFormSubmission[] = []

  async create(data: NewFormSubmission): Promise<Result<IFormSubmission, AppError>> {
    const now = new Date()
    const formSubmission: IFormSubmission = {
      id: this.items.length + 1,
      publicId: randomUUID(),
      name: data.name,
      lastName: data.lastName,
      email: data.email,
      phone: data.phone || null,
      decisaoPorCristo: data.decisaoPorCristo,
      religiousDataConsent: data.religiousDataConsent,
      ...religiousDataConsentProof(data.religiousDataConsent),
      location: data.location || null,
      ipAddress: data.ipAddress || null,
      marketingOptIn: data.marketingOptIn,
      marketingOptInAt: data.marketingOptIn ? now : null,
      createdAt: now,
      updatedAt: now,
    }

    this.items.push(formSubmission)
    return ok(formSubmission)
  }

  async findByEmail(email: string): Promise<Result<IFormSubmission, AppError>> {
    const submission = this.items.find((item) => item.email === email)

    if (!submission) {
      return err(new FormNotFoundError())
    }

    return ok(submission)
  }

  async recordMarketingOptIn(id: number): Promise<Result<void, AppError>> {
    const submission = this.items.find((item) => item.id === id)
    if (!submission) return err(new FormNotFoundError())

    submission.marketingOptIn = true
    submission.marketingOptInAt = new Date()
    return ok(undefined)
  }
}
