import { FormPayload } from '@modules/forms/dto/form-payload.type'

export const OUTBOX_EVENT_TYPES = {
  FORM_SUBMISSION_CREATED: 'FormSubmissionCreated',
  CHURCH_SEARCH_LEAD_CREATED: 'ChurchSearchLeadCreated',
  // The name of an outbox EVENT TYPE, not a credential — the heuristic pairs
  // the word "password" with a string literal on the same line. The real reset
  // token lives only in the transient payload below.
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords
  PASSWORD_RESET_REQUESTED: 'PasswordResetRequested',
} as const

export type ChurchSearchLeadPayload = {
  email: string
  phone?: string
  cep: string
  mode: 'pedestrian' | 'transport'
  nearestChurchName: string | null
  searchedAt: string
}

export type PasswordResetRequestedPayload = {
  userPublicId: string
  name: string
  email: string
  /** Token cru — vive apenas neste payload transitório (deletado no envio/expiração) e no e-mail. */
  token: string
  /** ISO string (o payload é serializado como JSON). */
  tokenExpiresAt: string
}

/**
 * União discriminada por `type`: o compilador garante o formato do payload
 * de cada tipo de evento e obriga eventos expiráveis a declararem `expiresAt`.
 */
export type OutboxEventInput =
  | {
      type: typeof OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED
      payload: FormPayload
      expiresAt?: undefined
    }
  | {
      type: typeof OUTBOX_EVENT_TYPES.CHURCH_SEARCH_LEAD_CREATED
      payload: ChurchSearchLeadPayload
      expiresAt?: undefined
    }
  | {
      type: typeof OUTBOX_EVENT_TYPES.PASSWORD_RESET_REQUESTED
      payload: PasswordResetRequestedPayload
      /** = tokenExpiresAt — após este instante o evento é deletado, nunca despachado. */
      expiresAt: Date
    }
