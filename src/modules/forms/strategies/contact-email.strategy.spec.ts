import { STAFF_LIST } from '@infra/mail/interfaces/mail-sender.interface'
import { describe, it, expect, beforeEach } from 'vitest'
import { ContactEmailStrategy } from './contact-email.strategy'
import { FormPayload } from '@modules/forms/dto/form-payload.type'
import { isOk, isErr } from '@common/utils/result'
import { InvalidFormPayloadError } from '@modules/forms/errors/invalid-form-payload-error'

const CONTACT = { name: 'João', lastName: 'Lima', email: 'joao@test.com' }

describe('ContactEmailStrategy', async () => {
  let strategy: ContactEmailStrategy

  beforeEach(() => {
    strategy = new ContactEmailStrategy()
  })

  describe('buildUserEmail', async () => {
    it('async builds a user-facing email addressed to the submitter', async () => {
      const result = await strategy.buildUserEmail({ name: 'João', email: 'joao@test.com' })

      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value.to).toBe('joao@test.com')
      expect(result.value.context).toEqual({ type: 'contact', recipient: 'user' })
      expect(typeof result.value.subject).toBe('string')
      expect(result.value.subject.length).toBeGreaterThan(0)
      expect(result.value.message).toContain('João')
      expect(result.value.html).toContain('João')
    })

    it('async fails with form.email when email is not a string', async () => {
      const result = await strategy.buildUserEmail({ name: 'João', email: 123 } as unknown as FormPayload)

      expect(isErr(result)).toBe(true)
      if (!isErr(result)) return
      expect(result.error).toBeInstanceOf(InvalidFormPayloadError)
      expect(result.error.message).toContain('form.email')
    })

    it('async checks email before name (short-circuits on the first invalid field)', async () => {
      const result = await strategy.buildUserEmail({ email: undefined, name: undefined } as unknown as FormPayload)

      expect(isErr(result)).toBe(true)
      if (!isErr(result)) return
      expect(result.error.message).toContain('form.email')
    })

    it('async fails with form.name when name is missing but email is valid', async () => {
      const result = await strategy.buildUserEmail({ email: 'joao@test.com' } as unknown as FormPayload)

      expect(isErr(result)).toBe(true)
      if (!isErr(result)) return
      expect(result.error.message).toContain('form.name')
    })
  })

  describe('buildStaffEmail', async () => {
    it('async builds an internal email addressed to the staff list', async () => {
      const result = await strategy.buildStaffEmail({
        name: 'João',
        lastName: 'Silva',
        email: 'joao@test.com',
        ipAddress: '203.0.113.9',
      })

      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value.to).toBe(STAFF_LIST)
      expect(result.value.context).toEqual({ type: 'contact', recipient: 'internal' })
      expect(result.value.message).toContain('203.0.113.9')
      // lastName must reach the HTML body (guards the `|| ''` fallback in getOptionalStringField)
      expect(result.value.html).toContain('Silva')
    })

    it('async treats an absent lastName identically to an empty-string lastName', async () => {
      const absent = await strategy.buildStaffEmail({ name: 'João', email: 'joao@test.com' })
      const empty = await strategy.buildStaffEmail({ name: 'João', email: 'joao@test.com', lastName: '' })

      expect(isOk(absent)).toBe(true)
      expect(isOk(empty)).toBe(true)
      if (!isOk(absent) || !isOk(empty)) return
      expect(absent.value).toEqual(empty.value)
      expect(absent.value.html).not.toContain('Stryker')
      expect(absent.value.html).not.toContain('undefined')
    })

    it('async checks email, then name, then lastName in order', async () => {
      const badEmail = await strategy.buildStaffEmail({ email: 1, name: 2, lastName: 3 } as unknown as FormPayload)
      const badName = await strategy.buildStaffEmail({
        email: 'joao@test.com',
        name: 2,
        lastName: 3,
      } as unknown as FormPayload)

      expect(isErr(badEmail)).toBe(true)
      expect(isErr(badName)).toBe(true)
      if (!isErr(badEmail) || !isErr(badName)) return
      expect(badEmail.error.message).toContain('form.email')
      expect(badName.error.message).toContain('form.name')
    })

    it('async rejects a non-string lastName with form.lastName', async () => {
      const result = await strategy.buildStaffEmail({
        name: 'João',
        email: 'joao@test.com',
        lastName: 42,
      } as unknown as FormPayload)

      expect(isErr(result)).toBe(true)
      if (!isErr(result)) return
      expect(result.error.message).toContain('form.lastName')
    })

    it('async shows a given phone formatted, and nothing for an absent, empty or non-string one', async () => {
      const withPhone = await strategy.buildStaffEmail({ ...CONTACT, phone: '21987654321' })
      const variants = await Promise.all(
        [
          { ...CONTACT },
          { ...CONTACT, phone: '' },
          { ...CONTACT, phone: null },
          { ...CONTACT, phone: 21987654321 },
        ].map((form) => strategy.buildStaffEmail(form as unknown as FormPayload)),
      )

      expect(isOk(withPhone)).toBe(true)
      if (!isOk(withPhone)) return
      expect(withPhone.value.message).toContain('Telefone: (21) 98765-4321')
      expect(withPhone.value.html).toContain('Telefone:')
      expect(withPhone.value.html).toContain('(21) 98765-4321')
      for (const result of variants) {
        expect(isOk(result)).toBe(true)
        if (!isOk(result)) return
        expect(result.value.message).not.toContain('Telefone')
        expect(result.value.html).not.toContain('Telefone')
        expect(result.value.html).not.toContain('21987654321')
      }
    })

    it('async includes a string ipAddress but never a non-string one', async () => {
      const withIp = await strategy.buildStaffEmail({
        name: 'João',
        email: 'joao@test.com',
        ipAddress: '198.51.100.4',
      })
      // A truthy non-string value would leak into the template if the type guard were removed.
      const numericIp = await strategy.buildStaffEmail({
        name: 'João',
        email: 'joao@test.com',
        ipAddress: 20250102,
      } as unknown as FormPayload)

      expect(isOk(withIp)).toBe(true)
      expect(isOk(numericIp)).toBe(true)
      if (!isOk(withIp) || !isOk(numericIp)) return
      expect(withIp.value.message).toContain('198.51.100.4')
      expect(numericIp.value.message).not.toContain('20250102')
      expect(numericIp.value.html).not.toContain('20250102')
    })

    it('async fails with form.email when email is invalid', async () => {
      const result = await strategy.buildStaffEmail({ name: 'João', email: false } as unknown as FormPayload)

      expect(isErr(result)).toBe(true)
      if (!isErr(result)) return
      expect(result.error.message).toContain('form.email')
    })
  })
})
