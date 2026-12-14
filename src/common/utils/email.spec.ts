import { describe, expect, it } from 'vitest'
import { emailSchema } from './email'

const local = (length: number) => 'a'.repeat(length)
const domain = (length: number) => `${'d'.repeat(length - 4)}.com`

describe('emailSchema', () => {
  it('accepts an address and stores it in lower case', () => {
    expect(emailSchema.parse('Maria.Silva@Example.com')).toBe('maria.silva@example.com')
  })

  it('accepts the longest local part and address RFC 5321 allows (64 and 254 characters)', () => {
    expect(emailSchema.safeParse(`${local(64)}@example.com`).success).toBe(true)
    expect(emailSchema.safeParse(`${local(64)}@${domain(189)}`).success).toBe(true)
  })

  it('refuses a local part over 64 characters, which no mail server delivers to', () => {
    expect(emailSchema.safeParse(`${local(65)}@example.com`).success).toBe(false)
  })

  it('says so with the same message as any malformed address', () => {
    const tooLong = emailSchema.safeParse(`${local(65)}@example.com`)
    const malformed = emailSchema.safeParse('sem-arroba')

    expect(tooLong.error?.issues[0].message).toBe(malformed.error?.issues[0].message)
  })

  it('refuses an address over 254 characters', () => {
    expect(emailSchema.safeParse(`${local(60)}@${domain(194)}`).success).toBe(false)
  })
})
