import { SessionRevokedError } from '@modules/auth/errors/session-revoked-error'
import { UserRole, type UsersRepository } from '@modules/users/repositories/users-repository.interface'
import { AppError } from '@common/errors/app-error'
import { Result, err, isErr, ok } from '@common/utils/result'

export interface VerifySessionRequest {
  publicId: string
  /** When the token was issued. */
  issuedAt: Date
}

export interface VerifySessionResponse {
  role: UserRole
}

/**
 * Whether a signed token still speaks for its account. The signature proves who
 * issued it, not that the account still exists, still has the role the token
 * carries, or has not reset its password since — a demoted admin, a deleted
 * account or a stolen pre-reset token would otherwise keep working until expiry.
 */
export class VerifySessionUseCase {
  constructor(private readonly usersRepository: UsersRepository) {}

  async execute({ publicId, issuedAt }: VerifySessionRequest): Promise<Result<VerifySessionResponse, AppError>> {
    const found = await this.usersRepository.findBy({ publicId })
    if (isErr(found)) return found

    const user = found.value
    if (!user || issuedAt.getTime() < (user.passwordChangedAt?.getTime() ?? Number.NEGATIVE_INFINITY)) {
      return err(new SessionRevokedError())
    }

    return ok({ role: user.role as UserRole })
  }
}
