import { describe, it, expect } from 'vitest'
import { buildSmokeMailRequests, parseSmokeArgs } from './mail-smoke-builder'

describe('mail-smoke-builder', () => {
  it('parses --to, --template, and --decision flags with safe defaults', () => {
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
  })

  it('throws a clear usage error when --to is missing or invalid', () => {
    expect(() => parseSmokeArgs([])).toThrow(/--to=/)
    expect(() => parseSmokeArgs(['--to=not-an-email'])).toThrow(/--to=/)
  })

  it('builds real ApologetIA welcome and staff SendMailRequest payloads', async () => {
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
    })
    expect(requests[0].html).toContain('Que bom ter você aqui!')
    expect(requests[0].html).toContain('sua decisão por Jesus')

    expect(requests[1]).toMatchObject({
      to: 'equipe@apologetia.com.br',
      subject: '[Decisão] Nova decisão por Cristo registrada',
    })
    expect(requests[1].html).toContain('Nova Decisão por Cristo!')
    expect(requests[1].subject).not.toMatch(/[\r\n]/)
  })
})
