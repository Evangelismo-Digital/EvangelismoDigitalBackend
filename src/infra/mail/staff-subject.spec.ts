import { describe, it, expect } from 'vitest'
import { buildStaffSubject, formatPersonDisplayName, formatProtocolCode } from './staff-subject'

describe('staff-subject', () => {
  describe('formatProtocolCode', () => {
    it('returns undefined when eventPublicId is missing or has no alphanumeric characters', () => {
      expect(formatProtocolCode(undefined)).toBeUndefined()
      expect(formatProtocolCode('')).toBeUndefined()
      expect(formatProtocolCode('---___!!!')).toBeUndefined()
    })

    it('strips non-alphanumeric characters, uppercases, and returns the last 6 characters', () => {
      expect(formatProtocolCode('ab-cd-1234')).toBe('CD1234')
      expect(formatProtocolCode('evt_99a8b7c6')).toBe('A8B7C6')
      expect(formatProtocolCode('a1b')).toBe('A1B')
    })
  })

  describe('formatPersonDisplayName', () => {
    it('returns trimmed name when lastName is omitted or empty', () => {
      expect(formatPersonDisplayName('Maria')).toBe('Maria')
      expect(formatPersonDisplayName('  Maria  ', undefined)).toBe('Maria')
      expect(formatPersonDisplayName('Maria', '')).toBe('Maria')
    })

    it('joins name and lastName, collapsing newlines, tabs, and repeated spaces while preserving single NBSP', () => {
      expect(formatPersonDisplayName('  João\r\n\t  Pedro  ', '  da   Silva  ')).toBe('João Pedro da Silva')
      expect(formatPersonDisplayName('João\u00A0Pedro', 'Silva')).toBe('João\u00A0Pedro Silva')
    })
  })

  describe('buildStaffSubject', () => {
    it('builds subjects for all categories with cleaned descriptor and protocol suffix', () => {
      expect(buildStaffSubject('decisao', '  Maria\r\nSilva  ', 'evt-123456')).toBe('[Decisão] Maria Silva — #123456')
      expect(buildStaffSubject('contato', 'João   Souza', 'abc-def789')).toBe('[Contato] João Souza — #DEF789')
      expect(buildStaffSubject('busca-igreja', 'CEP\t24020-085', 'id-00aa11')).toBe(
        '[Busca de Igreja] CEP 24020-085 — #00AA11',
      )
    })

    it('omits descriptor separator when descriptor is blank and omits suffix when eventPublicId is invalid', () => {
      expect(buildStaffSubject('decisao', '   ', 'evt-123456')).toBe('[Decisão] — #123456')
      expect(buildStaffSubject('contato', '')).toBe('[Contato]')
      expect(buildStaffSubject('busca-igreja', '   ', '---')).toBe('[Busca de Igreja]')
    })
  })
})
