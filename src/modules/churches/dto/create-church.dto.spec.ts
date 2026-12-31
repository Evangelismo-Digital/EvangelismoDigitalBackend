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
        denomination: '  ipb  ',
        phone: '  (21) 3333-4444  ',
        email: 'Contato@IPB.org.br',
        website: '  http://ipb.org.br  ',
      }),
    ).toMatchObject({
      denomination: 'IPB',
      phone: '2133334444',
      email: 'contato@ipb.org.br',
      website: 'http://ipb.org.br',
    })

    expect(
      createChurchBodySchema.parse({
        ...church({ lat: -22.9, lon: -43.1 }),
        phone: '(21) 99999-1234',
        website: 'https://ipb.org.br',
      }),
    ).toMatchObject({
      phone: '21999991234',
      website: 'https://ipb.org.br',
    })
  })

  it('rejects invalid phone, email, denomination, or non-http/malformed website with Portuguese messages', () => {
    const shortPhone = createChurchBodySchema.safeParse({ ...church({ lat: -22.9, lon: -43.1 }), phone: '123456789' })
    expect(shortPhone.success).toBe(false)
    expect(shortPhone.error?.issues[0]?.message).toBe('O telefone deve conter entre 10 e 11 dígitos')

    const longPhone = createChurchBodySchema.safeParse({ ...church({ lat: -22.9, lon: -43.1 }), phone: '219999912345' })
    expect(longPhone.success).toBe(false)
    expect(longPhone.error?.issues[0]?.message).toBe('O telefone deve conter entre 10 e 11 dígitos')

    const badEmail = createChurchBodySchema.safeParse({ ...church({ lat: -22.9, lon: -43.1 }), email: 'bad-email' })
    expect(badEmail.success).toBe(false)
    expect(badEmail.error?.issues[0]?.message).toBe('E-mail inválido')

    const jsWebsite = createChurchBodySchema.safeParse({
      ...church({ lat: -22.9, lon: -43.1 }),
      website: 'javascript:alert(1)',
    })
    expect(jsWebsite.success).toBe(false)
    expect(jsWebsite.error?.issues[0]?.message).toBe('O website deve ser uma URL http(s) válida')

    const malformedWebsite = createChurchBodySchema.safeParse({
      ...church({ lat: -22.9, lon: -43.1 }),
      website: 'not a url',
    })
    expect(malformedWebsite.success).toBe(false)
    expect(malformedWebsite.error?.issues[0]?.message).toBe('O website deve ser uma URL http(s) válida')

    expect(
      createChurchBodySchema.safeParse({ ...church({ lat: -22.9, lon: -43.1 }), denomination: '   ' }).success,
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
