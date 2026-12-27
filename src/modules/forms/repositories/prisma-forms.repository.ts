import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { religiousDataConsentProof } from '@modules/forms/constants/religious-data-consent'
import { FormNotFoundError } from '@modules/forms/errors/form-not-found-error'
import {
  FormsRepository,
  IFormSubmission,
  NewFormSubmission,
} from '@modules/forms/repositories/forms-repository.interface'
import { err, ok, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'

export class PrismaFormsRepository implements FormsRepository {
  constructor(
    private readonly dbContext: DatabaseContext,
    private readonly errorMapper: PrismaErrorMapper<AppError>,
  ) {}

  async create(data: NewFormSubmission): Promise<Result<IFormSubmission, AppError>> {
    try {
      const formSubmission = await this.dbContext.client.formSubmission.create({
        data: {
          ...data,
          ...religiousDataConsentProof(data.religiousDataConsent),
          marketingOptInAt: data.marketingOptIn ? new Date() : null,
        },
      })

      return ok(formSubmission)
    } catch (error) {
      return err(this.errorMapper.map(error))
    }
  }

  async findByEmail(email: string): Promise<Result<IFormSubmission, AppError>> {
    try {
      const formSubmission = await this.dbContext.client.formSubmission.findFirst({
        where: {
          email,
        },
      })

      if (!formSubmission) {
        return err(new FormNotFoundError())
      }

      return ok(formSubmission)
    } catch (error) {
      return err(this.errorMapper.map(error))
    }
  }

  async recordMarketingOptIn(id: number): Promise<Result<void, AppError>> {
    try {
      await this.dbContext.client.formSubmission.update({
        where: { id },
        data: { marketingOptIn: true, marketingOptInAt: new Date() },
      })

      return ok(undefined)
    } catch (error) {
      return err(this.errorMapper.map(error))
    }
  }
}
