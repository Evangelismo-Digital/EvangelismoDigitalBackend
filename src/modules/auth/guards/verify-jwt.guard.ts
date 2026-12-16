import type { FastifyReply, FastifyRequest } from 'fastify'
import { AUTH_ERRORS } from '@common/messages/errors/auth'
import { HTTP_STATUS } from '@common/constants/http-status'
import { HttpErrorMapper } from '@common/filters/http-error-mapper'
import { isErr } from '@common/utils/result'
import { SessionRevokedError } from '@modules/auth/errors/session-revoked-error'
import { makeVerifySessionUseCase } from '@modules/auth/factories/make-verify-session.service'

const SECOND_MS = 1000

/** When the token was issued: the millisecond claim when present, else `iat` (tokens issued before it existed). */
function issuedAt(user: FastifyRequest['user']): Date {
  return new Date(user.iatMs ?? (user.iat ?? 0) * SECOND_MS)
}

/**
 * A valid signature, then a session that still stands: the account exists and
 * has not reset its password since the token was issued. The role the routes
 * see is the account's role now, never the one frozen into the token.
 */
export async function verifyJwt(request: FastifyRequest, reply: FastifyReply) {
  try {
    await request.jwtVerify()
  } catch {
    return reply.code(HTTP_STATUS.UNAUTHORIZED).send({ message: AUTH_ERRORS.UNAUTHORIZED.message })
  }

  const session = await makeVerifySessionUseCase().execute({
    publicId: request.user.sub,
    issuedAt: issuedAt(request.user),
  })
  if (isErr(session)) {
    if (session.error instanceof SessionRevokedError) {
      return reply.code(HTTP_STATUS.UNAUTHORIZED).send({ message: AUTH_ERRORS.UNAUTHORIZED.message })
    }
    return HttpErrorMapper.map(session.error, reply)
  }

  request.user = { ...request.user, role: session.value.role }
}
