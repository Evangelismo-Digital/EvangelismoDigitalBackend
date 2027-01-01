import type { MailChannel } from '@infra/mail/interfaces/mail-sender.interface'
import { FormPayload } from '@modules/forms/dto/form-payload.type'

/** Each event is one e-mail, so what happens to one recipient never touches another. */
export const OUTBOX_EVENT_TYPES = {
  FORM_VISITOR_EMAIL_REQUESTED: 'FormVisitorEmailRequested',
  FORM_STAFF_EMAIL_REQUESTED: 'FormStaffEmailRequested',
  CHURCH_SEARCH_LEAD_CREATED: 'ChurchSearchLeadCreated',
  // The name of an outbox EVENT TYPE, not a credential — the heuristic pairs
  // the word "password" with a string literal on the same line. The real reset
  // token lives only in the transient payload below.
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords
  PASSWORD_RESET_REQUESTED: 'PasswordResetRequested',
} as const

type OutboxEventType = (typeof OUTBOX_EVENT_TYPES)[keyof typeof OUTBOX_EVENT_TYPES]

const CHANNEL_BY_EVENT_TYPE: ReadonlyMap<string, MailChannel> = new Map<OutboxEventType, MailChannel>([
  [OUTBOX_EVENT_TYPES.FORM_VISITOR_EMAIL_REQUESTED, 'brevo'],
  [OUTBOX_EVENT_TYPES.FORM_STAFF_EMAIL_REQUESTED, 'cloudflare-worker'],
  [OUTBOX_EVENT_TYPES.CHURCH_SEARCH_LEAD_CREATED, 'cloudflare-worker'],
  [OUTBOX_EVENT_TYPES.PASSWORD_RESET_REQUESTED, 'brevo'],
])

/** The channel an event leaves through; `undefined` for a type this version does not know. */
export function channelOfEventType(type: string): MailChannel | undefined {
  return CHANNEL_BY_EVENT_TYPE.get(type)
}

/** Only what the welcome e-mail says: the staff event carries the rest. */
export type FormVisitorEmailPayload = {
  name: string
  email: string
  decisaoPorCristo: boolean
}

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
      type: typeof OUTBOX_EVENT_TYPES.FORM_VISITOR_EMAIL_REQUESTED
      payload: FormVisitorEmailPayload
      expiresAt?: undefined
    }
  | {
      type: typeof OUTBOX_EVENT_TYPES.FORM_STAFF_EMAIL_REQUESTED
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
