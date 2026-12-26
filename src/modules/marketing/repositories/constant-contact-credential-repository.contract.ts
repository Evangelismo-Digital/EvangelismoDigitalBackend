import { describe, it, expect, beforeEach } from 'vitest'
import { isOk, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { ConstantContactCredentialRepository } from './constant-contact-credential-repository.interface'

/**
 * Run against the double and Postgres: the compare-and-swap is what keeps two
 * workers that refreshed at once from overwriting a rotated token with an older
 * one, and an array that always "wins" would hide exactly that.
 */
export interface ConstantContactCredentialRepositoryUnderTest {
  create: () => Promise<ConstantContactCredentialRepository> | ConstantContactCredentialRepository
}

const ID = 'default'
const secret = (name: string) => ({ ciphertext: `c-${name}`, iv: `i-${name}`, authTag: `t-${name}` })
const credential = (n: number) => ({
  refresh: secret(`refresh${n}`),
  access: { sealed: secret(`access${n}`), expiresAt: new Date('2026-12-27T12:00:00.000Z') },
  renewedAt: new Date('2026-12-26T12:00:00.000Z'),
})

function unwrap<T>(result: Result<T, AppError>): T {
  if (!isOk(result)) throw result.error
  return result.value
}

export function describeConstantContactCredentialRepositoryContract(
  label: string,
  setup: ConstantContactCredentialRepositoryUnderTest,
): void {
  describe(`ConstantContactCredentialRepository contract — ${label}`, () => {
    let repository: ConstantContactCredentialRepository

    beforeEach(async () => {
      repository = await setup.create()
    })

    it('answers null before anything is stored', async () => {
      expect(unwrap(await repository.load(ID))).toBeNull()
    })

    it('inserts the first credential at version 1 and reads it back', async () => {
      expect(unwrap(await repository.save(ID, credential(1), null))).toBe(1)
      expect(unwrap(await repository.load(ID))).toEqual({ ...credential(1), version: 1 })
    })

    it('refuses a second first-insert', async () => {
      unwrap(await repository.save(ID, credential(1), null))

      expect(unwrap(await repository.save(ID, credential(2), null))).toBeNull()
      expect(unwrap(await repository.load(ID))).toEqual({ ...credential(1), version: 1 })
    })

    it('updates only from the current version, bumping it', async () => {
      unwrap(await repository.save(ID, credential(1), null))

      expect(unwrap(await repository.save(ID, credential(2), 1))).toBe(2)
      expect(unwrap(await repository.save(ID, credential(3), 1))).toBeNull()
      expect(unwrap(await repository.load(ID))).toEqual({ ...credential(2), version: 2 })
    })

    it('stores a refresh token alone, clearing an older access token', async () => {
      const fresh = { refresh: secret('new'), access: null, renewedAt: null }
      unwrap(await repository.save(ID, credential(1), null))

      unwrap(await repository.save(ID, fresh, 1))

      expect(unwrap(await repository.load(ID))).toEqual({ ...fresh, version: 2 })
    })

    it('lets exactly one of two concurrent rotations win', async () => {
      unwrap(await repository.save(ID, credential(1), null))

      const results = await Promise.all([repository.save(ID, credential(2), 1), repository.save(ID, credential(3), 1)])

      expect(results.map(unwrap).filter((version) => version !== null)).toEqual([2])
    })
  })
}
