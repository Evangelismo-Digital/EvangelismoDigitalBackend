import { Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { SealedSecret } from '@infra/providers/constant-contact/token-cipher'

export interface SealedCredential {
  refresh: SealedSecret
  /** `null` right after an authorization: no access token has been asked for yet. */
  access: { sealed: SealedSecret; expiresAt: Date } | null
  /** When Constant Contact last renewed the tokens. */
  renewedAt: Date | null
}

export interface StoredCredential extends SealedCredential {
  /** Bumped on every write; the compare-and-swap token against stale overwrites. */
  version: number
}

/** Persistence for the sealed tokens, shared by every worker. It never sees the plaintext. */
export interface ConstantContactCredentialRepository {
  load(id: string): Promise<Result<StoredCredential | null, AppError>>

  /**
   * Compare-and-swap. `expectedVersion: null` inserts only when no row exists;
   * a number updates only when the stored version still equals it. Returns the
   * new version, or `null` when another writer got there first.
   */
  save(
    id: string,
    credential: SealedCredential,
    expectedVersion: number | null,
  ): Promise<Result<number | null, AppError>>
}
