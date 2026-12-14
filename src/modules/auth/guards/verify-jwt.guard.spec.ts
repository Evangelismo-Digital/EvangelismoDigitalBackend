import { beforeEach, describe, it, expect, vi } from 'vitest'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { verifyJwt } from './verify-jwt.guard'
import { AUTH_ERRORS } from '@common/messages/errors/auth'
import { err, ok } from '@common/utils/result'
import { InfrastructureError } from '@common/errors/infrastructure-error'
import { SessionRevokedError } from '@modules/auth/errors/session-revoked-error'

const execute = vi.fn()
vi.mock('@modules/auth/factories/make-verify-session.service', () => ({
  makeVerifySessionUseCase: () => ({ execute }),
}))

class InfraTestError extends InfrastructureError {
  constructor() {
    super({ code: 'INFRA_TEST_ERROR', message: 'falha de infra injetada' })
  }
}

function makeReply() {
  const reply = {
    sent: false,
    code: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
  }
  return reply as unknown as FastifyReply & typeof reply
}

function makeRequest(user: Record<string, unknown>, verify: () => Promise<unknown> = () => Promise.resolve(user)) {
  return { user, jwtVerify: vi.fn(verify) } as unknown as FastifyRequest & { jwtVerify: ReturnType<typeof vi.fn> }
}

beforeEach(() => {
  execute.mockReset()
})

describe('verifyJwt middleware', () => {
  it('lets a live session through with the role the account has now', async () => {
    execute.mockResolvedValue(ok({ role: 'DEFAULT' }))
    const request = makeRequest({ sub: 'user-1', role: 'ADMIN', iat: 1_700_000_000 })
    const reply = makeReply()

    await verifyJwt(request, reply)

    expect(reply.code).not.toHaveBeenCalled()
    expect(request.user.role).toBe('DEFAULT')
  })

  it('dates the session by the millisecond claim when the token carries it', async () => {
    execute.mockResolvedValue(ok({ role: 'DEFAULT' }))
    const request = makeRequest({ sub: 'user-1', iat: 1_700_000_000, iatMs: 1_700_000_000_456 })

    await verifyJwt(request, makeReply())

    expect(execute).toHaveBeenCalledWith({ publicId: 'user-1', issuedAt: new Date(1_700_000_000_456) })
  })

  it('dates an older token, without the millisecond claim, by its iat', async () => {
    execute.mockResolvedValue(ok({ role: 'DEFAULT' }))
    const request = makeRequest({ sub: 'user-1', iat: 1_700_000_000 })

    await verifyJwt(request, makeReply())

    expect(execute).toHaveBeenCalledWith({ publicId: 'user-1', issuedAt: new Date(1_700_000_000_000) })
  })

  it('answers a revoked session like any bad token: 401, generic message', async () => {
    execute.mockResolvedValue(err(new SessionRevokedError()))
    const reply = makeReply()

    await verifyJwt(makeRequest({ sub: 'user-1', iat: 1 }), reply)

    expect(reply.code).toHaveBeenCalledWith(401)
    expect(reply.send).toHaveBeenCalledWith({ message: AUTH_ERRORS.UNAUTHORIZED.message })
  })

  it('hands an unavailable database to the global error handler instead of calling it a bad token', async () => {
    const failure = new InfraTestError()
    execute.mockResolvedValue(err(failure))
    const reply = makeReply()

    await expect(verifyJwt(makeRequest({ sub: 'user-1', iat: 1 }), reply)).rejects.toBe(failure)

    expect(reply.code).not.toHaveBeenCalled()
  })

  it('responds 401 without looking the account up when the signature is bad', async () => {
    const request = makeRequest({}, () => Promise.reject(new Error('bad token')))
    const reply = makeReply()

    await expect(verifyJwt(request, reply)).resolves.not.toThrow()

    expect(reply.code).toHaveBeenCalledWith(401)
    expect(reply.send).toHaveBeenCalledWith({ message: AUTH_ERRORS.UNAUTHORIZED.message })
    expect(execute).not.toHaveBeenCalled()
  })
})
