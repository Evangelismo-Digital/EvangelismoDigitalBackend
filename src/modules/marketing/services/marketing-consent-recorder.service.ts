import { ok, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { logger } from '@infra/logger'
import { evaluateMarketingSignup, MarketingSignupInput } from '@modules/marketing/domain/marketing-signup-eligibility'
import {
  DueSignup,
  MarketingConsentRepository,
} from '@modules/marketing/repositories/marketing-consent-repository.interface'
import { MARKETING_CONSENT_SOURCE_FORMS, MARKETING_CONSENT_TEXT_VERSION } from '@modules/marketing/constants/consent'

/**
 * Records an explicit marketing opt-in as part of an accepted form submission.
 *
 * Runs inside the form's transaction, so the consent exists exactly when the
 * form does — that row is the durable hand-off the worker recovers from. No
 * provider call ever happens here: only the decision and the write.
 *
 * `listId` is `null` when `CTCT_LIST_ID` is absent or invalid; then there is no
 * destination to pin the consent to, and nothing is recorded.
 */
export class MarketingConsentRecorder {
  constructor(
    private readonly consents: MarketingConsentRepository,
    private readonly listId: string | null,
  ) {}

  async record(formSubmissionId: number, input: MarketingSignupInput): Promise<Result<DueSignup | null, AppError>> {
    const decision = evaluateMarketingSignup(input)
    if (!decision.eligible) {
      // Debug only, and never with the address: a missing opt-in is the common case.
      logger.debug({ reason: decision.reason }, 'Opt-in de marketing não registrado')
      return ok(null)
    }

    if (!this.listId) {
      logger.debug({ reason: 'list_not_configured' }, 'Opt-in de marketing não registrado')
      return ok(null)
    }

    return this.consents.create({
      formSubmissionId,
      ...decision.candidate,
      listId: this.listId,
      source: MARKETING_CONSENT_SOURCE_FORMS,
      consentTextVersion: MARKETING_CONSENT_TEXT_VERSION,
    })
  }
}
