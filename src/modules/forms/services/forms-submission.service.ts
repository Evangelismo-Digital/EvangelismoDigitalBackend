import { IOutboxEventRegistration } from '@infra/outbox/interfaces/outbox-event.interface'
import {
  FormsRepository,
  IFormSubmission,
  IFormSubmissionInputData,
} from '@modules/forms/repositories/forms-repository.interface'
import { IOutboxEvent } from '@infra/outbox/repositories/outbox-repository.interface'
import { ok, isOk, isErr, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { FormPayload } from '@modules/forms/dto/form-payload.type'
import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'
import type { DueSignup } from '@modules/marketing/repositories/marketing-consent-repository.interface'
import { MarketingConsentRecorder } from '@modules/marketing/services/marketing-consent-recorder.service'

export interface CreatedForm {
  kind: 'created'
  sanitizedFormSubmission: FormPayload
  /** One per e-mail; empty when the form's own e-mails are muted (FORMS_NOTIFICATION_EMAILS_ENABLED=false). */
  outboxEvents: IOutboxEvent[]
  /** The signup to ring the marketing worker for after commit; `null` without an explicit opt-in. */
  marketingSignup: DueSignup | null
}

/**
 * One form per address, so the route answers 409. Still a success here: a failure
 * would roll the transaction back and lose the opt-in this person just gave.
 */
export interface FormAlreadySubmitted {
  kind: 'already_submitted'
  marketingSignup: DueSignup | null
}

type Response = Result<CreatedForm | FormAlreadySubmitted, AppError>

export interface FormsSubmissionOptions {
  notificationEmailsEnabled: boolean
  consentRecorder: MarketingConsentRecorder | null
}

/** Existing behaviour: e-mails on, no marketing. The factory passes the real configuration. */
const DEFAULT_OPTIONS: FormsSubmissionOptions = { notificationEmailsEnabled: true, consentRecorder: null }

export class FormsSubmissionUseCase {
  constructor(
    private readonly formsSubmissionRepository: FormsRepository,
    private readonly eventRegistration: IOutboxEventRegistration,
    private readonly options: FormsSubmissionOptions = DEFAULT_OPTIONS,
  ) {}

  async execute(request: IFormSubmissionInputData): Promise<Response> {
    const existing = await this.formsSubmissionRepository.findByEmail(request.email)
    if (isOk(existing)) {
      return this.saveLaterOptIn(existing.value.id, request)
    }
    if (existing.error.body.code !== 'FORM_NOT_FOUND') {
      return existing
    }

    const religiousDataConsent = hasReligiousDataConsent(request)

    // 2. Persistência (Escrita)
    // Como este UseCase será decorado, esta chamada ocorrerá dentro de uma transação do Prisma
    const formSubmissionResult = await this.formsSubmissionRepository.create({
      name: request.name,
      lastName: request.lastName,
      email: request.email,
      phone: request.phone,
      // Sensitive data: without the consent it is never stored, answered or e-mailed.
      decisaoPorCristo: religiousDataConsent,
      religiousDataConsent,
      location: request.location || undefined,
      ipAddress: request.ipAddress || undefined,
      marketingOptIn: hasOptedIn(request),
    })

    if (isErr(formSubmissionResult)) {
      return formSubmissionResult
    }

    return this.registerSideEffects(formSubmissionResult.value, request)
  }

  /** The stored form stays as it was sent. An empty box is not an unsubscribe, so it changes nothing. */
  private async saveLaterOptIn(formSubmissionId: number, request: IFormSubmissionInputData): Promise<Response> {
    if (!hasOptedIn(request)) {
      return ok({ kind: 'already_submitted', marketingSignup: null })
    }

    const recorded = await this.formsSubmissionRepository.recordMarketingOptIn(formSubmissionId)
    if (isErr(recorded)) {
      return recorded
    }

    const signup = await this.recordMarketingConsent(formSubmissionId, request)
    return isErr(signup) ? signup : ok({ kind: 'already_submitted', marketingSignup: signup.value })
  }

  /** Same transaction as the form: the consent and the outbox events exist if, and only if, the form does. */
  private async registerSideEffects(
    formSubmission: IFormSubmission,
    request: IFormSubmissionInputData,
  ): Promise<Response> {
    // Sanitização: remove campos sensíveis ou desnecessários para a notificação
    const sanitizedFormSubmission = sanitize(formSubmission)

    const consentResult = await this.recordMarketingConsent(formSubmission.id, request)
    if (isErr(consentResult)) {
      return consentResult
    }

    const outboxEvents = await this.registerNotifications(sanitizedFormSubmission)
    if (isErr(outboxEvents)) {
      return outboxEvents
    }

    return ok({
      kind: 'created',
      sanitizedFormSubmission,
      outboxEvents: outboxEvents.value,
      marketingSignup: consentResult.value,
    })
  }

  private async recordMarketingConsent(
    formSubmissionId: number,
    request: IFormSubmissionInputData,
  ): Promise<Result<DueSignup | null, AppError>> {
    if (!this.options.consentRecorder) {
      return ok(null)
    }

    return this.options.consentRecorder.record(formSubmissionId, {
      marketingOptIn: request.marketingOptIn,
      email: request.email,
      name: request.name,
      lastName: request.lastName,
    })
  }

  /**
   * 3. Side-effect seguro (Outbox Pattern)
   *
   * Grava um evento por e-mail (visitante e equipe) em 'outbox_events' NA MESMA
   * TRANSAÇÃO do formulário. O ipAddress fica fora do payload persistido: é dado
   * sensível e desnecessário para o e-mail.
   */
  private async registerNotifications(form: SanitizedFormSubmission): Promise<Result<IOutboxEvent[], AppError>> {
    if (!this.options.notificationEmailsEnabled) {
      return ok([])
    }

    const visitor = await this.eventRegistration.register({
      type: OUTBOX_EVENT_TYPES.FORM_VISITOR_EMAIL_REQUESTED,
      payload: { name: form.name, email: form.email, decisaoPorCristo: form.decisaoPorCristo },
    })
    if (isErr(visitor)) return visitor

    const staff = await this.eventRegistration.register({
      type: OUTBOX_EVENT_TYPES.FORM_STAFF_EMAIL_REQUESTED,
      payload: {
        name: form.name,
        lastName: form.lastName,
        email: form.email,
        phone: form.phone,
        decisaoPorCristo: form.decisaoPorCristo,
        location: form.location,
      },
    })
    if (isErr(staff)) return staff

    return ok([visitor.value, staff.value])
  }
}

/** A decision for Jesus, from someone who ticked the 18+ consent for it (exactly `true`). */
function hasReligiousDataConsent(request: IFormSubmissionInputData): boolean {
  return request.decisaoPorCristo && request.religiousDataConsent === true
}

/** Exactly `true`: a string or a number is not someone ticking a box. */
function hasOptedIn(request: IFormSubmissionInputData): boolean {
  return request.marketingOptIn === true
}

type SanitizedFormSubmission = {
  name: string
  lastName: string
  email: string
  phone: string | null
  decisaoPorCristo: boolean
  location: string | null
  ipAddress: string | null
}

function sanitize(formSubmission: {
  name: string
  lastName: string
  email: string
  phone?: string | null
  decisaoPorCristo: boolean
  location?: string | null
  ipAddress?: string | null
}): SanitizedFormSubmission {
  return {
    name: formSubmission.name,
    lastName: formSubmission.lastName,
    email: formSubmission.email,
    phone: formSubmission.phone ?? null,
    decisaoPorCristo: formSubmission.decisaoPorCristo,
    location: formSubmission.location ?? null,
    ipAddress: formSubmission.ipAddress ?? null,
  }
}
