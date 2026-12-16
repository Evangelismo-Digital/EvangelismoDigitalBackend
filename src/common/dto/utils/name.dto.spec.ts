import { describe, expect, it } from 'vitest'
import { nameSchema } from './name.dto'

describe('nameSchema', () => {
  it('accepts a name from 4 to 255 characters, trimmed', () => {
    expect(nameSchema.parse('  Maria  ')).toBe('Maria')
    expect(nameSchema.parse('N'.repeat(255))).toHaveLength(255)
  })

  it('refuses a name shorter than 4 or longer than 255 characters', () => {
    expect(nameSchema.safeParse('Ana').success).toBe(false)
    expect(nameSchema.safeParse('   Ana   ').success).toBe(false)
    expect(nameSchema.safeParse('N'.repeat(256)).success).toBe(false)
  })
})
