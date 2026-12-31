import { Church, ChurchesRepository } from '@modules/churches/repositories/churches-repository.interface'
import { ChurchAlreadyExistsError } from '@modules/churches/errors/church-already-exists-error'
import { NoAddressError } from '@modules/churches/errors/no-address-error'
import { Result, ok, err, isErr } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'

interface CreateChurchUseCaseRequest {
  name: string
  denomination?: string
  address: string
  phone?: string | null
  email?: string | null
  website?: string | null
  sourceUrl?: string | null
  sourceId?: string | null
  lat: number
  lon: number
}

type CreateChurchUseCaseResponse = Church

export class CreateChurchUseCase {
  constructor(private readonly churchesRepository: ChurchesRepository) {}

  async execute(input: CreateChurchUseCaseRequest): Promise<Result<CreateChurchUseCaseResponse, AppError>> {
    if (!input.address || input.address.trim() === '') {
      return err(new NoAddressError())
    }

    const duplicate = await this.findDuplicate({ name: input.name, address: input.address })

    if (duplicate) {
      return duplicate
    }

    const createResult = await this.churchesRepository.createChurch(input)

    if (isErr(createResult)) {
      return createResult
    }

    return ok(createResult.value)
  }

  /**
   * A church is a duplicate when both its name and address already exist.
   * Identically named churches in different cities (or distinct congregations
   * sharing a building) are allowed.
   */
  private async findDuplicate(params: {
    name: string
    address: string
  }): Promise<Result<CreateChurchUseCaseResponse, AppError> | null> {
    const paramsResult = await this.churchesRepository.findByParams(params)

    if (isErr(paramsResult)) {
      return paramsResult
    }

    return paramsResult.value === null ? null : err(new ChurchAlreadyExistsError())
  }
}
