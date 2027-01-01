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
import type { IFormEmailStrategy } from './email-strategy.interface'

function strategyFor(form: FormPayload): IFormEmailStrategy {
  return form.decisaoPorCristo ? new DecisionForChristEmailStrategy() : new ContactEmailStrategy()
}

/** The welcome e-mail to whoever sent the form, through Brevo. */
export class FormVisitorEmailDispatchStrategy implements IOutboxDispatchStrategy {
  async buildDispatch(event: IOutboxEvent): Promise<Result<IOutboxDispatchPlan, AppError>> {
    const form = event.payload as FormPayload
    const email = await strategyFor(form).buildUserEmail(form)
    return isErr(email) ? email : ok({ email: email.value })
  }
}

/** The notice to the staff, through the Cloudflare relay (no Brevo credit). */
export class FormStaffEmailDispatchStrategy implements IOutboxDispatchStrategy {
  async buildDispatch(event: IOutboxEvent): Promise<Result<IOutboxDispatchPlan, AppError>> {
    const form = event.payload as FormPayload
    const email = await strategyFor(form).buildStaffEmail(form, event.publicId)
    return isErr(email) ? email : ok({ email: email.value })
  }
}
