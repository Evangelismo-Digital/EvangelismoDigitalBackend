import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'
import {
  FormStaffEmailDispatchStrategy,
  FormVisitorEmailDispatchStrategy,
} from '@modules/forms/strategies/form-email-dispatch.strategies'
import { ChurchSearchLeadDispatchStrategy } from '@modules/churches/strategies/church-search-lead-dispatch.strategy'
import { PasswordResetDispatchStrategy } from '@modules/auth/strategies/password-reset-dispatch.strategy'
import { OutboxDispatchStrategyRegistry } from './outbox-dispatch-strategy-registry'

/** Ponto único de registro das estratégias de despacho da Outbox. */
export function makeOutboxDispatchStrategyRegistry(): OutboxDispatchStrategyRegistry {
  return new OutboxDispatchStrategyRegistry([
    [OUTBOX_EVENT_TYPES.FORM_VISITOR_EMAIL_REQUESTED, new FormVisitorEmailDispatchStrategy()],
    [OUTBOX_EVENT_TYPES.FORM_STAFF_EMAIL_REQUESTED, new FormStaffEmailDispatchStrategy()],
    [OUTBOX_EVENT_TYPES.CHURCH_SEARCH_LEAD_CREATED, new ChurchSearchLeadDispatchStrategy()],
    [OUTBOX_EVENT_TYPES.PASSWORD_RESET_REQUESTED, new PasswordResetDispatchStrategy()],
  ])
}
