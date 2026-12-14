import { describe, expect, it } from 'vitest'
import { registerSchema } from './register-user.dto'
import { updateSchema } from './update-user.dto'

const registration = {
  name: 'Maria Silva',
  username: 'maria',
  email: 'Maria@Example.com',
  cpf: '529.982.247-25',
  password: 'Senha-Forte-123!',
}

describe('registerSchema', () => {
  it('accepts a registration, normalised', () => {
    expect(registerSchema.parse(registration)).toMatchObject({
      name: 'Maria Silva',
      email: 'maria@example.com',
      cpf: '529.982.247-25',
    })
  })

  it('refuses a name over 255 characters', () => {
    expect(registerSchema.safeParse({ ...registration, name: 'N'.repeat(256) }).success).toBe(false)
  })
})

describe('updateSchema', () => {
  it('accepts a partial update and drops fields it does not know', () => {
    expect(updateSchema.parse({ name: '  Maria Souza ', role: 'ADMIN' })).toEqual({ name: 'Maria Souza' })
  })

  it('applies the registration rule to the name: 4 to 255 characters', () => {
    expect(updateSchema.safeParse({ name: 'Ana' }).success).toBe(false)
    expect(updateSchema.safeParse({ name: 'N'.repeat(256) }).success).toBe(false)
  })
})
