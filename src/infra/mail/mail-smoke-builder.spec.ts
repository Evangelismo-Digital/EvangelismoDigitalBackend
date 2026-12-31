import { describe, it, expect } from 'vitest'
import { buildSmokeMailRequests, parseSmokeArgs } from './mail-smoke-builder'
import { contactUserTextTemplate } from './templates/contact-user/contact-user-text'
import { contactStaffTextTemplate } from './templates/contact-staff/contact-staff-text'
import { decisionForChristUserTextTemplate } from './templates/decision-for-christ-user/decision-for-christ-user-text'
import { decisionForChristStaffTextTemplate } from './templates/decision-for-christ-staff/decision-for-christ-staff-text'

describe('mail-smoke-builder', () => {
  it('parses --to, --template, and --decision flags with trimming and safe defaults', () => {
    expect(parseSmokeArgs(['--to=equipe@apologetia.com.br'])).toEqual({
      to: 'equipe@apologetia.com.br',
      template: 'both',
      decisaoPorCristo: true,
    })

    expect(parseSmokeArgs(['--to=user@example.com', '--template=welcome', '--decision=false'])).toEqual({
      to: 'user@example.com',
      template: 'welcome',
      decisaoPorCristo: false,
    })

    expect(parseSmokeArgs(['--to=  staff@example.com  ', '--template=  staff  ', '--decision=  false  '])).toEqual({
      to: 'staff@example.com',
      template: 'staff',
      decisaoPorCristo: false,
    })

    // Empty or unrecognized --template falls back to 'both'
    expect(parseSmokeArgs(['--to=user@example.com', '--template='])).toEqual({
      to: 'user@example.com',
      template: 'both',
      decisaoPorCristo: true,
    })
    expect(parseSmokeArgs(['--to=user@example.com', '--template=unknown'])).toEqual({
      to: 'user@example.com',
      template: 'both',
      decisaoPorCristo: true,
    })
  })

  it('throws a clear usage error when --to is missing or invalid', () => {
    expect(() => parseSmokeArgs([])).toThrow(/--to=/)
    expect(() => parseSmokeArgs(['--to=not-an-email'])).toThrow(/--to=/)
    expect(() => parseSmokeArgs(['--to=@example.com'])).toThrow(/--to=/)
    expect(() => parseSmokeArgs(['--to=user@'])).toThrow(/--to=/)
  })

  it('builds real ApologetIA decision welcome and staff SendMailRequest payloads with exact sample fields', async () => {
    const requests = await buildSmokeMailRequests({
      to: 'equipe@apologetia.com.br',
      template: 'both',
      decisaoPorCristo: true,
      assetsBaseUrl: 'https://evangelismo-digital-sage.vercel.app',
      replyToEmail: 'equipe@apologetia.com.br',
    })

    expect(requests).toHaveLength(2)
    expect(requests[0]).toMatchObject({
      to: 'equipe@apologetia.com.br',
      subject: 'Boas-vindas ao ApologetIA — Parabéns pela sua decisão por Cristo!',
      message: decisionForChristUserTextTemplate('Pedro').trim(),
    })
    expect(requests[0].html).toContain('Que bom ter você aqui!')
    expect(requests[0].html).toContain('sua decisão por Jesus')
    expect(requests[0].html).toContain('Pedro')

    expect(requests[1]).toMatchObject({
      to: 'equipe@apologetia.com.br',
      subject: '[Decisão] Nova decisão por Cristo registrada',
      message: decisionForChristStaffTextTemplate(
        'Pedro',
        'equipe@apologetia.com.br',
        '127.0.0.1',
        '(21) 98765-4321',
      ).trim(),
    })
    expect(requests[1].html).toContain('Nova Decisão por Cristo!')
    expect(requests[1].html).toContain('Pedro')
    expect(requests[1].html).toContain('Teste')
    expect(requests[1].html).toContain('(21) 98765-4321')
    expect(requests[1].html).toContain('Niterói, RJ')
    expect(requests[1].html).toContain('127.0.0.1')
    expect(requests[1].subject).not.toMatch(/[\r\n]/)
  })

  it('builds contact (decisaoPorCristo: false) payloads with exact subject and trimmed text', async () => {
    const requests = await buildSmokeMailRequests({
      to: 'contato@apologetia.com.br',
      template: 'both',
      decisaoPorCristo: false,
      assetsBaseUrl: 'https://evangelismo-digital-sage.vercel.app',
    })

    expect(requests).toHaveLength(2)
    expect(requests[0]).toMatchObject({
      to: 'contato@apologetia.com.br',
      subject: 'Boas-vindas ao ApologetIA, Pedro!',
      message: contactUserTextTemplate('Pedro').trim(),
    })
    expect(requests[1]).toMatchObject({
      to: 'contato@apologetia.com.br',
      subject: '[Contato] Novo formulário enviado',
      message: contactStaffTextTemplate('Pedro', 'contato@apologetia.com.br', '127.0.0.1', '(21) 98765-4321').trim(),
    })
  })

  it('filters generated requests when template is welcome or staff only', async () => {
    const welcomeOnly = await buildSmokeMailRequests({
      to: 'equipe@apologetia.com.br',
      template: 'welcome',
      decisaoPorCristo: true,
      assetsBaseUrl: 'https://evangelismo-digital-sage.vercel.app',
    })
    expect(welcomeOnly).toHaveLength(1)
    expect(welcomeOnly[0].subject).toBe('Boas-vindas ao ApologetIA — Parabéns pela sua decisão por Cristo!')

    const staffOnly = await buildSmokeMailRequests({
      to: 'equipe@apologetia.com.br',
      template: 'staff',
      decisaoPorCristo: false,
      assetsBaseUrl: 'https://evangelismo-digital-sage.vercel.app',
    })
    expect(staffOnly).toHaveLength(1)
    expect(staffOnly[0].subject).toBe('[Contato] Novo formulário enviado')
  })
})
