import { describe, expect, it } from 'vitest'
import { containsNulCharacter } from './contains-nul-character'

describe('containsNulCharacter', () => {
  it('finds a NUL in a string, nested values and object keys', () => {
    expect(containsNulCharacter('a\u0000b')).toBe(true)
    expect(containsNulCharacter({ user: { name: ['ok', 'x\u0000'] } })).toBe(true)
    expect(containsNulCharacter({ 'chave\u0000': 'ok' })).toBe(true)
    expect(containsNulCharacter({ limpo: 'ok', sujo: 'x\u0000' })).toBe(true)
    expect(containsNulCharacter(['ok', 'x\u0000'])).toBe(true)
  })

  it('passes everything else, including other control characters and non-strings', () => {
    expect(containsNulCharacter({ name: 'Maria\tSilva\n', age: 30, active: true, tags: [], nothing: null })).toBe(false)
    expect(containsNulCharacter(undefined)).toBe(false)
  })
})
