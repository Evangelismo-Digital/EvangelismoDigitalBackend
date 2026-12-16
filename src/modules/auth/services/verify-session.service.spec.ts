import { describe, expect, it, vi } from 'vitest'
import { InMemoryUsersRepository } from '@modules/users/repositories/in-memory-users.repository'
import type { CreateUser } from '@modules/users/repositories/users-repository.interface'
import { InfrastructureError } from '@common/errors/infrastructure-error'
import { err, isErr, isOk, ok } from '@common/utils/result'
import { SessionRevokedError } from '@modules/auth/errors/session-revoked-error'
import { VerifySessionUseCase } from './verify-session.service'

class InfraTestError extends InfrastructureError {
  constructor() {
    super({ code: 'INFRA_TEST_ERROR', message: 'falha de infra injetada' })
  }
}

const PASSWORD_CHANGED_AT = new Date('2026-12-14T12:00:00.000Z')

async function makeSut(seed: { role?: 'ADMIN' | 'DEFAULT'; passwordChangedAt?: Date | null } = {}) {
  const usersRepository = new InMemoryUsersRepository()
  const created = await usersRepository.create({
    name: 'Maria Silva',
    email: 'maria@example.com',
    username: 'maria',
    passwordHash: 'hash',
    cpf: '52998224725',
    ...seed,
  } as unknown as CreateUser)
  if (!isOk(created)) throw new Error('seed failed')
  return { sut: new VerifySessionUseCase(usersRepository), usersRepository, publicId: created.value.publicId }
}

describe('VerifySessionUseCase', () => {
  it('answers with the role the account has now, not the one the token was issued with', async () => {
    const { sut, publicId } = await makeSut({ role: 'DEFAULT' })

    const result = await sut.execute({ publicId, issuedAt: new Date() })

    expect(result).toEqual(ok({ role: 'DEFAULT' }))
  })

  it('accepts a session of an account whose password never changed', async () => {
    const { sut, publicId } = await makeSut({ role: 'ADMIN', passwordChangedAt: null })

    const result = await sut.execute({ publicId, issuedAt: new Date('2020-01-01T00:00:00.000Z') })

    expect(result).toEqual(ok({ role: 'ADMIN' }))
  })

  it('accepts a session opened at or after the last password change', async () => {
    const { sut, publicId } = await makeSut({ passwordChangedAt: PASSWORD_CHANGED_AT })

    const atChange = await sut.execute({ publicId, issuedAt: PASSWORD_CHANGED_AT })
    const after = await sut.execute({ publicId, issuedAt: new Date(PASSWORD_CHANGED_AT.getTime() + 1) })

    expect(isOk(atChange) && isOk(after)).toBe(true)
  })

  it('revokes a session opened before the last password change', async () => {
    const { sut, publicId } = await makeSut({ passwordChangedAt: PASSWORD_CHANGED_AT })

    const result = await sut.execute({ publicId, issuedAt: new Date(PASSWORD_CHANGED_AT.getTime() - 1) })

    expect(isErr(result) && result.error).toBeInstanceOf(SessionRevokedError)
  })

  it('revokes a session of an account that no longer exists', async () => {
    const { sut } = await makeSut()

    const result = await sut.execute({ publicId: '00000000-0000-0000-0000-000000000000', issuedAt: new Date() })

    expect(isErr(result) && result.error).toBeInstanceOf(SessionRevokedError)
  })

  it('passes a repository failure through instead of calling it a revoked session', async () => {
    const { sut, usersRepository, publicId } = await makeSut()
    const failure = new InfraTestError()
    vi.spyOn(usersRepository, 'findBy').mockResolvedValueOnce(err(failure))

    const result = await sut.execute({ publicId, issuedAt: new Date() })

    expect(isErr(result) && result.error).toBe(failure)
  })
})
