import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { evaluateMarketingSignup } from './marketing-signup-eligibility'

const base = { marketingOptIn: true, email: 'maria@example.com', name: 'Maria', lastName: 'Souza' }

describe('evaluateMarketingSignup', () => {
  it('accepts an explicit JSON true and keeps both names', () => {
    expect(evaluateMarketingSignup(base)).toEqual({
      eligible: true,
      candidate: { email: 'maria@example.com', firstName: 'Maria', lastName: 'Souza' },
    })
  })

  it.each([
    ['missing', undefined],
    ['false', false],
    ['the string "true"', 'true'],
    ['the string "false"', 'false'],
    ['the number 1', 1],
    ['an array', [true]],
    ['an object', { value: true }],
    ['null', null],
    ['the string "on"', 'on'],
  ])('skips with no_opt_in when consent is %s', (_label, marketingOptIn) => {
    expect(evaluateMarketingSignup({ ...base, marketingOptIn })).toEqual({ eligible: false, reason: 'no_opt_in' })
  })

  it('never opts in for anything other than the boolean true (property)', () => {
    fc.assert(
      fc.property(
        fc.anything().filter((value) => value !== true),
        (marketingOptIn) => {
          expect(evaluateMarketingSignup({ ...base, marketingOptIn })).toEqual({ eligible: false, reason: 'no_opt_in' })
        },
      ),
    )
  })

  it('trims and lowercases the address', () => {
    const decision = evaluateMarketingSignup({ ...base, email: '  Maria.Souza@Example.COM ' })
    expect(decision).toEqual({
      eligible: true,
      candidate: { email: 'maria.souza@example.com', firstName: 'Maria', lastName: 'Souza' },
    })
  })

  it.each([
    ['a dotless ı', 'marıa@example.com'],
    ['a sharp ß', 'straße@example.com'],
  ])('skips an address with %s instead of folding it into a different ASCII address', (_label, email) => {
    // Upper-casing would turn these into maria@ / strasse@ — someone else's mailbox.
    expect(evaluateMarketingSignup({ ...base, email })).toEqual({ eligible: false, reason: 'invalid_email' })
  })

  it('accepts an address of exactly 50 characters', () => {
    const email = `${'a'.repeat(38)}@example.com` // 38 + 12 = 50
    expect(email).toHaveLength(50)
    expect(evaluateMarketingSignup({ ...base, email })).toMatchObject({ eligible: true, candidate: { email } })
  })

  it('skips (never truncates) an address of 51 characters', () => {
    const email = `${'a'.repeat(39)}@example.com`
    expect(email).toHaveLength(51)
    expect(evaluateMarketingSignup({ ...base, email })).toEqual({ eligible: false, reason: 'email_too_long' })
  })

  it('measures the 50-character limit after trimming', () => {
    const email = `  ${'a'.repeat(38)}@example.com  `
    expect(evaluateMarketingSignup({ ...base, email })).toMatchObject({ eligible: true })
  })

  it.each([
    ['a malformed address', 'not-an-email'],
    ['a non-string', 42],
    ['an array of addresses', ['maria@example.com']],
    ['an empty string', '   '],
  ])('skips with invalid_email for %s', (_label, email) => {
    expect(evaluateMarketingSignup({ ...base, email })).toEqual({ eligible: false, reason: 'invalid_email' })
  })

  it('checks consent before the address, so a missing opt-in never inspects the email', () => {
    expect(evaluateMarketingSignup({ ...base, marketingOptIn: false, email: 'bad' })).toEqual({
      eligible: false,
      reason: 'no_opt_in',
    })
  })

  it.each([
    ['blank', '   '],
    ['longer than 50 characters', 'x'.repeat(51)],
    ['not a string', 7],
    ['absent', undefined],
  ])('omits a first name that is %s, keeping the signup', (_label, name) => {
    const decision = evaluateMarketingSignup({ ...base, name })
    expect(decision).toEqual({ eligible: true, candidate: { email: 'maria@example.com', lastName: 'Souza' } })
  })

  it('omits only the invalid last name and keeps the first', () => {
    const decision = evaluateMarketingSignup({ ...base, lastName: '' })
    expect(decision).toEqual({ eligible: true, candidate: { email: 'maria@example.com', firstName: 'Maria' } })
  })

  it('trims names and keeps one of exactly 50 characters', () => {
    const fifty = 'y'.repeat(50)
    const decision = evaluateMarketingSignup({ ...base, name: `  ${fifty}  `, lastName: ' Souza ' })
    expect(decision).toEqual({
      eligible: true,
      candidate: { email: 'maria@example.com', firstName: fifty, lastName: 'Souza' },
    })
  })
})
