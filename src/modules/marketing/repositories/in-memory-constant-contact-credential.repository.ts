import { ok, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import {
  ConstantContactCredentialRepository,
  SealedCredential,
  StoredCredential,
} from './constant-contact-credential-repository.interface'

/** Test double; held to the same contract as the Prisma implementation. */
export class InMemoryConstantContactCredentialRepository implements ConstantContactCredentialRepository {
  public rows = new Map<string, StoredCredential>()

  async load(id: string): Promise<Result<StoredCredential | null, AppError>> {
    const row = this.rows.get(id)
    return ok(row ? { ...row } : null)
  }

  async save(
    id: string,
    credential: SealedCredential,
    expectedVersion: number | null,
  ): Promise<Result<number | null, AppError>> {
    const current = this.rows.get(id)
    if ((current?.version ?? null) !== expectedVersion) {
      return ok(null)
    }

    const version = (expectedVersion ?? 0) + 1
    this.rows.set(id, { ...credential, version })
    return ok(version)
  }
}
