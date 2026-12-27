/**
 * The consent copy the frontend shows next to the opt-in checkbox, versioned.
 *
 * The version is recorded server-side with every opt-in and never trusted from
 * the client: it is evidence of what the person agreed to. Changing the wording
 * in EvangelismoDigitalFront means bumping this value in the same release.
 *
 * Text for 2026-12-v1:
 *   "Quero receber e-mails do ApologetIA com novidades e conteúdos. Posso
 *    cancelar a inscrição a qualquer momento."
 */
export const MARKETING_CONSENT_TEXT_VERSION = '2026-12-v1'

/** Where the opt-in came from: the only form that collects one today. */
export const MARKETING_CONSENT_SOURCE_FORMS = 'forms.submit-form'
