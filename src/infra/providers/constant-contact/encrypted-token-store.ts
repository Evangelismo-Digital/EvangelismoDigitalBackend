import { ok, err, isErr, Result } from '@common/utils/result'
import { ConstantContactCredentialRepository } from '@modules/marketing/repositories/constant-contact-credential-repository.interface'
import { ConstantContactError } from './errors/constant-contact-error'
import { decryptSecret, encryptSecret } from './token-cipher'

/** One credential per deployment. */
export const CTCT_CREDENTIAL_ID = 'default'
/** Bound into each ciphertext, so a token cannot be moved to another field or row. */
const REFRESH_PURPOSE = `constant-contact:${CTCT_CREDENTIAL_ID}`
const ACCESS_PURPOSE = `${REFRESH_PURPOSE}:access`

export interface ConstantContactTokens {
  refreshToken: string
  access: { token: string; expiresAt: Date } | null
  renewedAt: Date | null
}

export type StoredTokens = ConstantContactTokens & { version: number }

/**
 * The tokens every worker shares, sealed before they reach the database and opened
 * only here. A row that cannot be opened (wrong key, tampering) is reported, never
 * silently replaced: only a new approval by a person (`authorize`) overwrites it.
 */
export class EncryptedTokenStore {
  constructor(
    private readonly repository: ConstantContactCredentialRepository,
    private readonly key: Buffer,
  ) {}

  async load(): Promise<Result<StoredTokens | null, ConstantContactError>> {
    const stored = await this.repository.load(CTCT_CREDENTIAL_ID)
    if (isErr(stored)) return err(new ConstantContactError('token_store_unavailable'))
    if (!stored.value) return ok(null)

    const { refresh, access, renewedAt, version } = stored.value
    try {
      return ok({
        refreshToken: decryptSecret(refresh, this.key, REFRESH_PURPOSE),
        access: access && {
          token: decryptSecret(access.sealed, this.key, ACCESS_PURPOSE),
          expiresAt: access.expiresAt,
        },
        renewedAt,
        version,
      })
    } catch {
      return err(new ConstantContactError('token_store_unreadable'))
    }
  }

  /** Compare-and-swap; `null` means another worker saved first. */
  async save(
    tokens: ConstantContactTokens,
    expectedVersion: number | null,
  ): Promise<Result<number | null, ConstantContactError>> {
    const saved = await this.repository.save(
      CTCT_CREDENTIAL_ID,
      {
        refresh: encryptSecret(tokens.refreshToken, this.key, REFRESH_PURPOSE),
        access: tokens.access && {
          sealed: encryptSecret(tokens.access.token, this.key, ACCESS_PURPOSE),
          expiresAt: tokens.access.expiresAt,
        },
        renewedAt: tokens.renewedAt,
      },
      expectedVersion,
    )
    return isErr(saved) ? err(new ConstantContactError('token_store_unavailable')) : ok(saved.value)
  }

  /** Stores the refresh token of a new approval over whatever is there, readable or not. */
  async authorize(refreshToken: string): Promise<Result<void, ConstantContactError>> {
    const current = await this.repository.load(CTCT_CREDENTIAL_ID)
    if (isErr(current)) return err(new ConstantContactError('token_store_unavailable'))

    const saved = await this.save({ refreshToken, access: null, renewedAt: null }, current.value?.version ?? null)
    if (isErr(saved)) return saved
    return saved.value === null ? err(new ConstantContactError('token_store_unavailable')) : ok(undefined)
  }
}
