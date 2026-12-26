import { beforeEach, describe, expect, it } from 'vitest'
import { USERS_PAGE_SIZE } from '@common/constants/pagination'
import { isErr, isOk, type Result } from '@common/utils/result'
import type { AppError } from '@common/errors/app-error'
import { UserNotFoundError } from '@modules/users/errors/user-not-found-error'
import { UserRole, type CreateUser, type UsersRepository } from './users-repository.interface'

function unwrap<T>(result: Result<T, AppError>): T {
  if (!isOk(result)) throw result.error
  return result.value
}
const errorOf = (result: Result<unknown, AppError>) => (isErr(result) ? result.error : undefined)

const person = (name: string): CreateUser => ({
  name,
  username: `user-${name}`,
  email: `${name}@example.com`,
  cpf: `cpf-${name}`,
  passwordHash: `hash-${name}`,
  role: UserRole.DEFAULT,
})

export function describeUsersRepositoryContract(
  label: string,
  create: () => Promise<UsersRepository> | UsersRepository,
): void {
  describe(`UsersRepository contract — ${label}`, () => {
    let users: UsersRepository

    beforeEach(async () => {
      users = await create()
    })

    it('stores a person who can then be found by any unique field', async () => {
      const maria = unwrap(await users.create({ ...person('maria'), role: UserRole.ADMIN }))
      await users.create(person('joana'))

      expect(maria).toMatchObject({ ...person('maria'), role: 'ADMIN', token: null, loginAttempts: 0 })
      for (const where of [
        { id: maria.id },
        { publicId: maria.publicId },
        { email: maria.email },
        { username: maria.username },
        { cpf: maria.cpf },
      ]) {
        expect(unwrap(await users.findBy(where))).toEqual(maria)
      }
    })

    it('finds nobody when nothing was asked, or nothing matches', async () => {
      await users.create(person('maria'))

      expect(unwrap(await users.findBy({}))).toBeNull()
      expect(unwrap(await users.findBy({ email: 'nobody@example.com' }))).toBeNull()
      expect(unwrap(await users.findByToken({ token: 'unknown' }))).toBeNull()
    })

    it('finds whoever matches any of the fields asked for', async () => {
      const maria = unwrap(await users.create(person('maria')))

      expect(unwrap(await users.findBy({ email: maria.email, cpf: 'another' }))?.id).toBe(maria.id)
    })

    it('searches names in any case, and only names', async () => {
      await users.create({ ...person('Maria Souza'), email: 'ms@example.com' })
      await users.create({ ...person('Ana'), email: 'maria.ana@example.com' })

      expect(unwrap(await users.search('mARIA', 1)).map(({ name }) => name)).toEqual(['Maria Souza'])
    })

    it('pages through the search showing each person exactly once, even after one is edited', async () => {
      const total = USERS_PAGE_SIZE + 5
      const created: string[] = []
      for (let i = 0; i < total; i++) {
        created.push(unwrap(await users.create(person(`maria-${i}`))).publicId)
      }
      const first = unwrap(await users.search('maria', 1))
      await users.update(created[0], { username: 'edited-between-pages' })
      const second = unwrap(await users.search('maria', 2))

      expect(first).toHaveLength(USERS_PAGE_SIZE)
      expect([...first, ...second].map(({ publicId }) => publicId)).toEqual(created)
      expect(unwrap(await users.search('maria', 3))).toEqual([])
    })

    it('changes only what was sent', async () => {
      const maria = unwrap(await users.create(person('maria')))

      const updated = unwrap(await users.update(maria.publicId, { name: 'Maria Souza' }))

      expect(updated).toEqual({ ...maria, name: 'Maria Souza', updatedAt: updated.updatedAt })
      expect(unwrap(await users.list())).toEqual([updated])
    })

    it('stores a password-reset token, finds its owner by it, and forgets it with the new password', async () => {
      const { publicId } = unwrap(await users.create(person('maria')))
      const tokenExpiresAt = new Date('2099-01-01T00:00:00Z')
      await users.updatePassword(publicId, { token: 'hashed', tokenExpiresAt })
      expect(unwrap(await users.findByToken({ token: 'hashed' }))).toMatchObject({ publicId, tokenExpiresAt })

      await users.updatePassword(publicId, { passwordHash: 'new', token: null, tokenExpiresAt: null })

      expect(unwrap(await users.findByToken({ token: 'hashed' }))).toBeNull()
      expect(unwrap(await users.findBy({ publicId }))?.passwordHash).toBe('new')
    })

    it('clears the reset tokens that expired up to now, and says how many', async () => {
      const now = new Date('2026-12-26T12:00:00Z')
      for (const [name, expires] of [
        ['past', '2026-12-26T11:59:59Z'],
        ['this-instant', '2026-12-26T12:00:00Z'],
        ['future', '2026-12-26T12:00:01Z'],
      ]) {
        const { publicId } = unwrap(await users.create(person(name)))
        await users.updatePassword(publicId, { token: name, tokenExpiresAt: new Date(expires) })
      }
      await users.create(person('without-token'))

      expect(unwrap(await users.clearExpiredResetTokens(now))).toBe(2)

      const tokens = unwrap(await users.list()).map(({ token }) => token)
      expect(tokens.filter((token) => token !== null)).toEqual(['future'])
      expect(unwrap(await users.clearExpiredResetTokens(now))).toBe(0)
    })

    it('deletes one person and leaves the others', async () => {
      const maria = unwrap(await users.create(person('maria')))
      const joana = unwrap(await users.create(person('joana')))

      expect(unwrap(await users.delete(maria.publicId)).publicId).toBe(maria.publicId)

      expect(unwrap(await users.list())).toEqual([joana])
    })

    it('says "not found" when the person does not exist', async () => {
      const nobody = '00000000-0000-4000-8000-000000000000'

      expect(errorOf(await users.update(nobody, { name: 'x' }))).toBeInstanceOf(UserNotFoundError)
      expect(errorOf(await users.updatePassword(nobody, { token: null }))).toBeInstanceOf(UserNotFoundError)
      expect(errorOf(await users.delete(nobody))).toBeInstanceOf(UserNotFoundError)
    })
  })
}
