import { ConstantContactCredential, Prisma, PrismaClient } from '@prisma/client'
import { ok, err, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import {
  ConstantContactCredentialRepository,
  SealedCredential,
  StoredCredential,
} from './constant-contact-credential-repository.interface'

const UNIQUE_VIOLATION = 'P2002'

/** The sealed tokens. Used by the worker only, never inside a form transaction. */
export class PrismaConstantContactCredentialRepository implements ConstantContactCredentialRepository {
  // Every failure is infrastructure: a DatabaseQueryError, sanitised by the handler.
  private readonly errorMapper = new PrismaErrorMapper({})

  constructor(private readonly prisma: PrismaClient) {}

  async load(id: string): Promise<Result<StoredCredential | null, AppError>> {
    try {
      const row = await this.prisma.constantContactCredential.findUnique({ where: { id } })
      return ok(row ? fromRow(row) : null)
    } catch (error) {
      return err(this.errorMapper.map(error))
    }
  }

  async save(
    id: string,
    credential: SealedCredential,
    expectedVersion: number | null,
  ): Promise<Result<number | null, AppError>> {
    try {
      return ok(
        expectedVersion === null
          ? await this.insertFirst(id, credential)
          : await this.replace(id, credential, expectedVersion),
      )
    } catch (error) {
      return err(this.errorMapper.map(error))
    }
  }

  private async insertFirst(id: string, credential: SealedCredential): Promise<number | null> {
    try {
      const row = await this.prisma.constantContactCredential.create({ data: { id, ...toRow(credential), version: 1 } })
      return row.version
    } catch (error) {
      // Someone else stored it first: a lost race, not a failure.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === UNIQUE_VIOLATION) return null
      throw error
    }
  }

  private async replace(id: string, credential: SealedCredential, expectedVersion: number): Promise<number | null> {
    const { count } = await this.prisma.constantContactCredential.updateMany({
      where: { id, version: expectedVersion },
      data: { ...toRow(credential), version: expectedVersion + 1 },
    })
    return count === 1 ? expectedVersion + 1 : null
  }
}

function toRow({ refresh, access, renewedAt }: SealedCredential) {
  return { ...refresh, ...accessColumns(access), renewedAt }
}

function accessColumns(access: SealedCredential['access']) {
  if (!access) return { accessCiphertext: null, accessIv: null, accessAuthTag: null, accessExpiresAt: null }
  const { ciphertext, iv, authTag } = access.sealed
  return { accessCiphertext: ciphertext, accessIv: iv, accessAuthTag: authTag, accessExpiresAt: access.expiresAt }
}

function fromRow(row: ConstantContactCredential): StoredCredential {
  const { accessCiphertext, accessIv, accessAuthTag, accessExpiresAt } = row
  return {
    refresh: { ciphertext: row.ciphertext, iv: row.iv, authTag: row.authTag },
    access:
      accessCiphertext && accessIv && accessAuthTag && accessExpiresAt
        ? {
            sealed: { ciphertext: accessCiphertext, iv: accessIv, authTag: accessAuthTag },
            expiresAt: accessExpiresAt,
          }
        : null,
    renewedAt: row.renewedAt,
    version: row.version,
  }
}
