import {
  IOutboxDispatchPlan,
  IOutboxDispatchStrategy,
} from '@infra/outbox/interfaces/outbox-dispatch-strategy.interface'
import { IOutboxEvent } from '@infra/outbox/repositories/outbox-repository.interface'
import { FormPayload } from '@modules/forms/dto/form-payload.type'
import { Result, ok, isErr } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { ContactEmailStrategy } from './contact-email.strategy'
import { DecisionForChristEmailStrategy } from './decision-for-christ-email.strategy'
import { resolveStaffRecipient } from './form-payload-fields'

/**
 * Despacho de eventos FormSubmissionCreated: e-mail de boas-vindas ao usuário +
 * um único e-mail interno para o endereço oficial da equipe (`STAFF_EMAIL`,
 * fallback `ADMIN_EMAIL`), roteado pelo Cloudflare Email Routing.
 */
export class FormSubmissionDispatchStrategy implements IOutboxDispatchStrategy {
  constructor(private readonly staffRecipient?: string) {}

  async buildDispatch(event: IOutboxEvent): Promise<Result<IOutboxDispatchPlan, AppError>> {
    const payload = event.payload as FormPayload
    const strategy = payload.decisaoPorCristo ? new DecisionForChristEmailStrategy() : new ContactEmailStrategy()

    const userJobResult = await strategy.buildUserEmail(payload)
    if (isErr(userJobResult)) {
      return userJobResult
    }

    const staffJobResult = await strategy.buildStaffEmail(payload, event.publicId)
    if (isErr(staffJobResult)) {
      return staffJobResult
    }

    const staffEmail = { ...staffJobResult.value, to: resolveStaffRecipient(this.staffRecipient) }

    return ok({ emails: [userJobResult.value, staffEmail] })
  }
}
