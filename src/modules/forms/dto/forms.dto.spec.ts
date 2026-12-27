import { nameSchema } from '@common/dto/utils/name.dto'
import { describe, it, expect } from 'vitest'
import { formsSchema } from './forms.dto'

const VALID = { name: 'Maria', lastName: 'Silva', email: 'Maria@Example.com', decisaoPorCristo: false }

describe('formsSchema phone', () => {
  it('accepts a form without a phone', () => {
    expect(formsSchema.parse(VALID).phone).toBeUndefined()
  })

  it('keeps a masked phone as digits', () => {
    expect(formsSchema.parse({ ...VALID, phone: '(21) 98765-4321' }).phone).toBe('21987654321')
  })

  it('treats a blank phone as not given', () => {
    expect(formsSchema.parse({ ...VALID, phone: '' }).phone).toBeUndefined()
  })

  it('rejects an invalid phone on the phone field', () => {
    const result = formsSchema.safeParse({ ...VALID, phone: '1234' })

    expect(result.success).toBe(false)
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([['phone']])
  })
})

describe('formsSchema names', () => {
  const base = { name: 'Maria', lastName: 'Silva', email: 'maria@example.com', decisaoPorCristo: false }

  it('drops the spaces around a name, and refuses one made of spaces', () => {
    expect(formsSchema.parse({ ...base, name: ' Maria ', lastName: ' Silva ' })).toMatchObject({
      name: 'Maria',
      lastName: 'Silva',
    })
    expect(formsSchema.safeParse({ ...base, name: '    ' }).success).toBe(false)
  })

  // The frontend accepts names from 2 characters; the route used to demand 4, so
  // "Ana" or "Li" saw success (Web3Forms) while the backend silently refused them
  // — and with them, their marketing opt-in.
  it.each([
    ['Li', 'Souza'],
    ['Ana', 'Lu'],
  ])('accepts short real names (%s %s)', (name, lastName) => {
    expect(formsSchema.safeParse({ ...base, name, lastName }).success).toBe(true)
  })

  it.each([
    ['a one-letter name', { name: 'A' }],
    ['a one-letter surname', { lastName: 'B' }],
    ['a name that is only spaces', { name: '   ' }],
  ])('still rejects %s', (_label, override) => {
    expect(formsSchema.safeParse({ ...base, ...override }).success).toBe(false)
  })

  it('trims surrounding spaces from both names', () => {
    const parsed = formsSchema.parse({ ...base, name: '  Ana ', lastName: '  Lu  ' })

    expect(parsed.name).toBe('Ana')
    expect(parsed.lastName).toBe('Lu')
  })

  it('rejects a surname that is only spaces', () => {
    expect(formsSchema.safeParse({ ...base, lastName: '    ' }).success).toBe(false)
  })

  it('leaves user registration names at their own minimum of 4', () => {
    expect(nameSchema.safeParse('Ana').success).toBe(false)
    expect(nameSchema.safeParse('Anna').success).toBe(true)
  })
})

describe('formsSchema religiousDataConsent', () => {
  it.each([
    ['true', true],
    ['the string "true"', 'true'],
    ['an object', { yes: 1 }],
  ])('accepts any value (%s): a malformed consent drops the decision, never the contact', (_label, value) => {
    expect(formsSchema.parse({ ...VALID, religiousDataConsent: value }).religiousDataConsent).toEqual(value)
  })

  it('documents in the OpenAPI schema that the decision needs it', () => {
    expect(formsSchema.shape.religiousDataConsent.meta()).toEqual({
      description:
        'Maior de 18 anos e autoriza o uso da informação religiosa (LGPD, art. 11). Sem `true`, `decisaoPorCristo` é descartado.',
    })
  })
})

describe('formsSchema marketingOptIn', () => {
  it.each([
    ['true', true],
    ['false', false],
    ['the string "true"', 'true'],
    ['an object', { yes: 1 }],
  ])('accepts any opt-in value (%s) so a malformed one never fails the form', (_label, marketingOptIn) => {
    const parsed = formsSchema.parse({ ...VALID, marketingOptIn })

    expect(parsed.marketingOptIn).toEqual(marketingOptIn)
  })

  it('documents in the OpenAPI schema that only `true` subscribes', () => {
    expect(formsSchema.shape.marketingOptIn.meta()).toEqual({
      description: 'Opt-in explícito para e-mails de marketing do ApologetIA. Só `true` inscreve.',
    })
  })
})
