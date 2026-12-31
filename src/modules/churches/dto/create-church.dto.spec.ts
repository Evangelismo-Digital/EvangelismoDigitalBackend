import { describe, expect, it } from 'vitest'
import { createChurchBodySchema } from './create-church.dto'

const church = (coordinates: Record<string, unknown>) => ({
  name: 'Igreja Batista Central',
  address: 'Rua da Conceição, 100 - Centro, Niterói - RJ',
  ...coordinates,
})

describe('createChurchBodySchema coordinates', () => {
  it('accepts numbers and numeric text, as numbers', () => {
    expect(createChurchBodySchema.parse(church({ lat: -22.9, lon: -43.1 }))).toMatchObject({ lat: -22.9, lon: -43.1 })
    expect(createChurchBodySchema.parse(church({ lat: ' -22.9 ', lon: '-43.1' }))).toMatchObject({
      lat: -22.9,
      lon: -43.1,
    })
  })

  it.each([
    ['null', null],
    ['an empty string', ''],
    ['blank text', '   '],
    ['a boolean', true],
    ['an array', []],
    ['words', 'norte'],
    ['infinity as text', 'Infinity'],
  ])('refuses %s', (_, value) => {
    expect(createChurchBodySchema.safeParse(church({ lat: -22.9, lon: value })).success).toBe(false)
  })

  it('keeps the latitude and longitude ranges', () => {
    expect(createChurchBodySchema.safeParse(church({ lat: -91, lon: 0 })).success).toBe(false)
    expect(createChurchBodySchema.safeParse(church({ lat: 0, lon: 181 })).success).toBe(false)
  })
})

describe('createChurchBodySchema name, address, and metadata', () => {
  it('preserves casing while trimming whitespace and defaults denomination to OTHER', () => {
    expect(
      createChurchBodySchema.parse({
        name: '  Igreja Batista Central  ',
        address: '  Rua da Conceição, 100 - Centro, Niterói - RJ  ',
        lat: -22.9,
        lon: -43.1,
      }),
    ).toMatchObject({
      name: 'Igreja Batista Central',
      address: 'Rua da Conceição, 100 - Centro, Niterói - RJ',
      denomination: 'OTHER',
    })
  })

  it('accepts optional denomination, phone (normalized to digits), email, and website', () => {
    expect(
      createChurchBodySchema.parse({
        ...church({ lat: -22.9, lon: -43.1 }),
        denomination: 'ipb',
        phone: '(21) 99999-1234',
        email: 'Contato@IPB.org.br',
        website: 'https://ipb.org.br',
      }),
    ).toMatchObject({
      denomination: 'IPB',
      phone: '21999991234',
      email: 'contato@ipb.org.br',
      website: 'https://ipb.org.br',
    })
  })

  it('rejects invalid phone, email, or non-http website', () => {
    expect(createChurchBodySchema.safeParse({ ...church({ lat: -22.9, lon: -43.1 }), phone: '123' }).success).toBe(
      false,
    )
    expect(
      createChurchBodySchema.safeParse({ ...church({ lat: -22.9, lon: -43.1 }), email: 'bad-email' }).success,
    ).toBe(false)
    expect(
      createChurchBodySchema.safeParse({ ...church({ lat: -22.9, lon: -43.1 }), website: 'javascript:alert(1)' })
        .success,
    ).toBe(false)
  })
})

describe('createChurchBodySchema messages', () => {
  const messages = (input: Record<string, unknown>) =>
    createChurchBodySchema.safeParse(input).error?.issues.map((issue) => issue.message)

  it('explain each limit in Portuguese', () => {
    expect(messages({ name: 'Ig', address: 'Rua', lat: -91, lon: 0 })).toEqual([
      'O nome deve ter no mínimo 3 caracteres',
      'O endereço deve ter no mínimo 5 caracteres',
      'Latitude deve ser >= -90',
    ])
    expect(messages(church({ lat: 91, lon: -181 }))).toEqual(['Latitude deve ser <= 90', 'Longitude deve ser >= -180'])
    expect(messages(church({ lat: 0, lon: 181 }))).toEqual(['Longitude deve ser <= 180'])
  })
})
