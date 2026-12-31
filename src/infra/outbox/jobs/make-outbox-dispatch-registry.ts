import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'
import { FormSubmissionDispatchStrategy } from '@modules/forms/strategies/form-submission-dispatch.strategy'
import { ChurchSearchLeadDispatchStrategy } from '@modules/churches/strategies/church-search-lead-dispatch.strategy'
import { PasswordResetDispatchStrategy } from '@modules/auth/strategies/password-reset-dispatch.strategy'
import { OutboxDispatchStrategyRegistry } from './outbox-dispatch-strategy-registry'

/** Ponto único de registro das estratégias de despacho da Outbox. */
export function makeOutboxDispatchStrategyRegistry(): OutboxDispatchStrategyRegistry {
  return new OutboxDispatchStrategyRegistry([
    [OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED, new FormSubmissionDispatchStrategy()],
    [OUTBOX_EVENT_TYPES.CHURCH_SEARCH_LEAD_CREATED, new ChurchSearchLeadDispatchStrategy()],
    [OUTBOX_EVENT_TYPES.PASSWORD_RESET_REQUESTED, new PasswordResetDispatchStrategy()],
  ])
}
