import { describe, it, expect, vi, beforeEach } from 'vitest'
import { isOk } from '@common/utils/result'
import { makeSendEmailUseCase } from './make-send-email.service'

const brevoSendMock = vi.hoisted(() => vi.fn().mockResolvedValue({ messageId: '<brevo-1>' }))
const cloudflareSendMock = vi.hoisted(() => vi.fn().mockResolvedValue({ messageId: '<cf-1>' }))
const nodemailerCtorSpy = vi.hoisted(() => vi.fn())

vi.mock('@infra/mail/brevo-mail-sender', () => ({
  BrevoMailSender: class {
    send = brevoSendMock
  },
}))

vi.mock('@infra/mail/cloudflare-worker-mail-sender', () => ({
  CloudflareWorkerMailSender: class {
    send = cloudflareSendMock
  },
}))

vi.mock('@infra/mail/nodemailer-mail-sender', () => ({
  NodemailerMailSender: class {
    constructor() {
      nodemailerCtorSpy()
    }
    send = vi.fn()
  },
}))

describe('makeSendEmailUseCase (channel routing: Brevo default + Cloudflare Worker, no Nodemailer fallback)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('dispatches default emails through BrevoMailSender and never falls back to NodemailerMailSender', async () => {
    const useCase = makeSendEmailUseCase()

    const result = await useCase.execute({
      to: 'visitante@example.com',
      subject: 'Teste',
      message: 'Olá',
      html: '<p>Olá</p>',
    })

    expect(isOk(result)).toBe(true)
    expect(brevoSendMock).toHaveBeenCalledOnce()
    expect(cloudflareSendMock).not.toHaveBeenCalled()
    expect(nodemailerCtorSpy).not.toHaveBeenCalled()
  })

  it('routes channel=cloudflare-worker emails exclusively to CloudflareWorkerMailSender without touching Brevo', async () => {
    const useCase = makeSendEmailUseCase()

    const result = await useCase.execute({
      to: 'equipe@apologetia.com.br',
      replyTo: 'maria@email.com',
      subject: 'Busca de igreja - CEP 24020-085',
      message: 'Nova busca',
      html: '<p>Nova busca</p>',
      channel: 'cloudflare-worker',
    })

    expect(isOk(result)).toBe(true)
    expect(cloudflareSendMock).toHaveBeenCalledOnce()
    expect(brevoSendMock).not.toHaveBeenCalled()
    expect(nodemailerCtorSpy).not.toHaveBeenCalled()
  })
})
