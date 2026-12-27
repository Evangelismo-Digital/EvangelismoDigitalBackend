/**
 * The 18+ and consent copy the frontend shows under "Tomou uma decisão por Jesus
 * hoje?", versioned. That answer is religious, so it is sensitive data (LGPD,
 * art. 11) and is only kept with this consent.
 *
 * The version is recorded server-side and never trusted from the client: it is
 * evidence of what the person agreed to. Changing the wording in
 * EvangelismoDigitalFront means bumping this value in the same release.
 *
 * Text for 2026-12-v1:
 *   "Sou maior de 18 anos e autorizo o ApologetIA a usar esta informação
 *    religiosa para entrar em contato comigo, conforme a LGPD."
 */
const RELIGIOUS_DATA_CONSENT_TEXT_VERSION = '2026-12-v1'

/** What is stored next to a consent: when it was given (server clock) and to which text. */
export function religiousDataConsentProof(consented: boolean) {
  return {
    religiousDataConsentAt: consented ? new Date() : null,
    religiousDataConsentTextVersion: consented ? RELIGIOUS_DATA_CONSENT_TEXT_VERSION : null,
  }
}
