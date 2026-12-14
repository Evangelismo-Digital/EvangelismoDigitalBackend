import { ErrorType } from '@common/types/error-type/error-type'
import { DomainError } from '@common/errors/domain-error'
import { AUTH_ERRORS } from '@common/messages/errors/auth'

/**
 * A validly signed token whose session no longer stands: the account is gone,
 * or its password changed after the token was issued. Answered with the same
 * generic "Não autorizado!" as any bad token, so it reveals nothing.
 */
export class SessionRevokedError extends DomainError {
  constructor() {
    super(AUTH_ERRORS.UNAUTHORIZED, ErrorType.UNAUTHORIZED)
  }
}
