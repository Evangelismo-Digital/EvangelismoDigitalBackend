import { describe, expect, it } from 'vitest'
import { churchSearchLeadBodySchema } from './church-search-lead.dto'

const validLead = {
  email: 'Maria@Example.COM',
  phone: '(21) 98765-4321',
  cep: '24020-085',
  mode: 'pedestrian' as const,
  nearestChurchName: 'Igreja Batista Central',
}

describe('churchSearchLeadBodySchema', () => {
  it('parses, trims, and normalizes valid lead payloads', () => {
    const parsed = churchSearchLeadBodySchema.parse({
      email: '  Maria@Example.COM  ',
      phone: '(21) 98765-4321',
      cep: '24020-085',
      mode: 'pedestrian',
      nearestChurchName: '  Igreja Batista Central  ',
    })

    expect(parsed).toEqual({
      email: 'maria@example.com',
      phone: '21987654321',
      cep: '24020085',
      mode: 'pedestrian',
      nearestChurchName: 'Igreja Batista Central',
    })
  })

  it('accepts both pedestrian and transport modes and rejects invalid modes', () => {
    expect(churchSearchLeadBodySchema.parse({ ...validLead, mode: 'pedestrian' }).mode).toBe('pedestrian')
    expect(churchSearchLeadBodySchema.parse({ ...validLead, mode: 'transport' }).mode).toBe('transport')
    expect(churchSearchLeadBodySchema.safeParse({ ...validLead, mode: 'car' }).success).toBe(false)
    expect(churchSearchLeadBodySchema.safeParse({ ...validLead, mode: '' }).success).toBe(false)
  })

  it('normalizes CEP by stripping non-digits and requires exactly 8 digits', () => {
    expect(churchSearchLeadBodySchema.parse({ ...validLead, cep: '24020085' }).cep).toBe('24020085')
    expect(churchSearchLeadBodySchema.parse({ ...validLead, cep: '24.020-085' }).cep).toBe('24020085')

    for (const badCep of ['1', '2402008', '240200850', 'abcdefgh', '']) {
      const result = churchSearchLeadBodySchema.safeParse({ ...validLead, cep: badCep })
      expect(result.success).toBe(false)
      expect(result.error?.issues[0]?.message).toBe('CEP deve conter 8 dígitos')
    }
  })

  it('normalizes optional/nullable/blank nearestChurchName to null and enforces max 200 chars', () => {
    expect(churchSearchLeadBodySchema.parse({ ...validLead, nearestChurchName: '' }).nearestChurchName).toBeNull()
    expect(churchSearchLeadBodySchema.parse({ ...validLead, nearestChurchName: '   ' }).nearestChurchName).toBeNull()
    expect(churchSearchLeadBodySchema.parse({ ...validLead, nearestChurchName: null }).nearestChurchName).toBeNull()

    const { nearestChurchName: _omitted, ...withoutName } = validLead
    expect(churchSearchLeadBodySchema.parse(withoutName).nearestChurchName).toBeNull()

    const maxLenName = 'A'.repeat(200)
    expect(churchSearchLeadBodySchema.parse({ ...validLead, nearestChurchName: maxLenName }).nearestChurchName).toBe(
      maxLenName,
    )
    expect(churchSearchLeadBodySchema.safeParse({ ...validLead, nearestChurchName: 'A'.repeat(201) }).success).toBe(
      false,
    )
  })

  it('validates email and optional phone fields', () => {
    expect(churchSearchLeadBodySchema.safeParse({}).success).toBe(false)
    expect(churchSearchLeadBodySchema.safeParse({ ...validLead, email: 'invalid' }).success).toBe(false)
    expect(churchSearchLeadBodySchema.safeParse({ ...validLead, phone: '123' }).success).toBe(false)
    expect(churchSearchLeadBodySchema.parse({ ...validLead, phone: '' }).phone).toBeUndefined()
  })
})
