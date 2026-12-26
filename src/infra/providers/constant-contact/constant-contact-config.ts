import { z } from 'zod'

/**
 * Turning the raw `CTCT_*` variables into a decision: off, on, or misconfigured.
 *
 * The env schema declares these leniently on purpose. A strict schema would make
 * a typo in a marketing credential stop the API from booting, and the brief is
 * explicit that the form must keep working: a misconfigured integration disables
 * itself, names the settings at fault (never their values), and nothing else
 * changes. This function is that decision, kept pure so every branch is a test.
 */

export interface ConstantContactRawEnv {
  CTCT_ENABLED?: string
  CTCT_CLIENT_ID?: string
  CTCT_CLIENT_SECRET?: string
  CTCT_REFRESH_TOKEN?: string
  CTCT_LIST_ID?: string
  CTCT_TOKEN_ENCRYPTION_KEY?: string
}

export interface ConstantContactConfig {
  /** The Developer Portal "API Key". */
  clientId: string
  clientSecret: string
  /** Only seeds the encrypted store on first use; the stored token always wins. */
  refreshTokenSeed: string | undefined
  listId: string
  encryptionKey: Buffer
}

export type ConstantContactConfigResolution =
  | { state: 'disabled' }
  | { state: 'enabled'; config: ConstantContactConfig }
  | { state: 'misconfigured'; problems: string[] }

const ENCRYPTION_KEY_BYTES = 32
const uuid = z.uuid()

export function resolveConstantContactConfig(raw: ConstantContactRawEnv): ConstantContactConfigResolution {
  if (raw.CTCT_ENABLED?.trim() !== '1') {
    return { state: 'disabled' }
  }

  const problems: string[] = []
  const required = {
    clientId: requiredValue(raw.CTCT_CLIENT_ID, 'CTCT_CLIENT_ID', problems),
    clientSecret: requiredValue(raw.CTCT_CLIENT_SECRET, 'CTCT_CLIENT_SECRET', problems),
    listId: requiredListId(raw.CTCT_LIST_ID, problems),
    encryptionKey: decodeKey(raw.CTCT_TOKEN_ENCRYPTION_KEY, problems),
  }

  if (!isComplete(required)) {
    return { state: 'misconfigured', problems }
  }

  return { state: 'enabled', config: { ...required, refreshTokenSeed: trimmed(raw.CTCT_REFRESH_TOKEN) } }
}

type Resolved<T> = { [K in keyof T]: Exclude<T[K], undefined> }

function isComplete<T extends Record<string, unknown>>(values: T): values is Resolved<T> {
  return Object.values(values).every((value) => value !== undefined)
}

/**
 * The destination list, whether or not sync is enabled: consent is recorded
 * against it while sync is off, so a later enablement cannot move those opt-ins
 * to a different list.
 */
export function resolveMarketingListId(raw: Pick<ConstantContactRawEnv, 'CTCT_LIST_ID'>): string | null {
  const value = trimmed(raw.CTCT_LIST_ID)?.toLowerCase()
  return value && uuid.safeParse(value).success ? value : null
}

function trimmed(value: string | undefined): string | undefined {
  return value?.trim() || undefined
}

function requiredValue(value: string | undefined, name: string, problems: string[]): string | undefined {
  const result = trimmed(value)
  if (!result) problems.push(`${name} is missing`)
  return result
}

function requiredListId(value: string | undefined, problems: string[]): string | undefined {
  const listId = resolveMarketingListId({ CTCT_LIST_ID: value })
  if (!listId) problems.push(trimmed(value) ? 'CTCT_LIST_ID is not a UUID' : 'CTCT_LIST_ID is missing')
  return listId ?? undefined
}

function decodeKey(value: string | undefined, problems: string[]): Buffer | undefined {
  const encoded = trimmed(value)
  if (!encoded) {
    problems.push('CTCT_TOKEN_ENCRYPTION_KEY is missing')
    return undefined
  }

  const key = Buffer.from(encoded, 'base64')
  if (key.length !== ENCRYPTION_KEY_BYTES) {
    problems.push('CTCT_TOKEN_ENCRYPTION_KEY must be 32 bytes, base64-encoded')
    return undefined
  }

  return key
}

interface StartupLogger {
  info(fields: Record<string, unknown>, message: string): void
  warn(fields: Record<string, unknown>, message: string): void
}

/**
 * The one startup line about the integration, per process. A misconfiguration
 * is a single actionable warning that names the settings (never their values)
 * and says what still works; nothing else in the process changes.
 */
export function reportConstantContactConfig(resolution: ConstantContactConfigResolution, log: StartupLogger): void {
  if (resolution.state === 'misconfigured') {
    log.warn(
      { problems: resolution.problems },
      'Constant Contact desativada: corrija as variáveis listadas e reinicie. O formulário continua funcionando e os opt-ins seguem gravados.',
    )
    return
  }

  if (resolution.state === 'enabled') {
    log.info({ listId: resolution.config.listId }, 'Constant Contact ativa: sincronização de opt-ins pelo worker')
    return
  }

  log.info({}, 'Constant Contact desligada (CTCT_ENABLED≠1): nenhuma chamada ao provedor')
}
