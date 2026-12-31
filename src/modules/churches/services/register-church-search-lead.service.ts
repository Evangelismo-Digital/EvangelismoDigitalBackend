import { Result, ok, isErr } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { IOutboxEvent } from '@infra/outbox/repositories/outbox-repository.interface'
import { IOutboxEventRegistration } from '@infra/outbox/interfaces/outbox-event.interface'
import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'
import type { ChurchSearchLeadBody } from '@modules/churches/dto/church-search-lead.dto'

export class RegisterChurchSearchLeadUseCase {
  constructor(private readonly eventRegistration: IOutboxEventRegistration) {}

  async execute(input: ChurchSearchLeadBody): Promise<Result<IOutboxEvent, AppError>> {
    const result = await this.eventRegistration.register({
      type: OUTBOX_EVENT_TYPES.CHURCH_SEARCH_LEAD_CREATED,
      payload: {
        email: input.email,
        ...(input.phone ? { phone: input.phone } : {}),
        cep: input.cep,
        mode: input.mode,
        nearestChurchName: input.nearestChurchName,
        searchedAt: new Date().toISOString(),
      },
    })

    if (isErr(result)) {
      return result
    }

    return ok(result.value)
  }
}
