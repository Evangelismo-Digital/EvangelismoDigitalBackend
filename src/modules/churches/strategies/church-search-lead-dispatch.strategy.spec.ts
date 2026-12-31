import { describe, it, expect } from 'vitest'
import { ChurchSearchLeadDispatchStrategy } from './church-search-lead-dispatch.strategy'
import { IOutboxEvent, IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { isOk, isErr } from '@common/utils/result'
import { InvalidFormPayloadError } from '@modules/forms/errors/invalid-form-payload-error'

function makeEvent(payload: Record<string, unknown>, publicId = '01a2c8e7-2914-724c-878b-f907d47e278c'): IOutboxEvent {
  return {
    id: 1,
    publicId,
    type: 'ChurchSearchLeadCreated',
    status: IOutboxEventStatus.PENDING,
    payload,
    attempts: 0,
    occurredAt: new Date('2026-12-30T21:15:00.000Z'),
    sendingAt: undefined,
    expiresAt: undefined,
    pendingRecipients: [],
  }
}

describe('ChurchSearchLeadDispatchStrategy', () => {
  const strategy = new ChurchSearchLeadDispatchStrategy('equipe@apologetia.com.br')

  it('builds a single cloudflare-worker channel email with ApologetIA HTML, replyTo, and formatted fields', async () => {
    const result = await strategy.buildDispatch(
      makeEvent({
        email: 'maria@email.com',
        phone: '21987654321',
        cep: '24020085',
        mode: 'pedestrian',
        nearestChurchName: 'Igreja Batista Central',
        searchedAt: '2026-12-30T21:15:00.000Z',
      }),
    )

    expect(isOk(result)).toBe(true)
    if (!isOk(result)) return
    expect(result.value.emails).toHaveLength(1)
    const [mail] = result.value.emails
    expect(mail.to).toBe('equipe@apologetia.com.br')
    expect(mail.replyTo).toBe('maria@email.com')
    expect(mail.channel).toBe('cloudflare-worker')
    expect(mail.subject).toBe('[Busca de Igreja] CEP 24020-085 — #7E278C')
    expect(mail.context).toEqual({ type: 'church-search', recipient: 'internal' })
    expect(mail.html).toContain('Igreja Batista Central')
    expect(mail.html).toContain('(21) 98765-4321')
    expect(mail.html).toContain('a pé')
    expect(mail.message).toContain('CEP: 24020-085')
    expect(mail.message).toContain('Igreja mais próxima: Igreja Batista Central')
  })

  it('produces distinct subjects for two searches on the same CEP so Gmail never threads them together', async () => {
    const payload = {
      email: 'maria@email.com',
      phone: '21987654321',
      cep: '24020085',
      mode: 'pedestrian',
      nearestChurchName: 'Igreja Batista Central',
      searchedAt: '2026-12-30T21:15:00.000Z',
    }
    const first = await strategy.buildDispatch(makeEvent(payload, '01a2c8e7-2914-724c-878b-f907d47e278c'))
    const second = await strategy.buildDispatch(makeEvent(payload, '01a2c8e7-2914-724c-878b-f907d4ab1234'))

    expect(isOk(first) && isOk(second)).toBe(true)
    if (!isOk(first) || !isOk(second)) return
    expect(first.value.emails[0].subject).toBe('[Busca de Igreja] CEP 24020-085 — #7E278C')
    expect(second.value.emails[0].subject).toBe('[Busca de Igreja] CEP 24020-085 — #AB1234')
    expect(first.value.emails[0].subject).not.toBe(second.value.emails[0].subject)
  })

  it('renders fallback copy when phone and nearestChurchName are absent', async () => {
    const result = await strategy.buildDispatch(
      makeEvent({
        email: 'joao@email.com',
        phone: '',
        cep: '24230100',
        mode: 'transport',
        nearestChurchName: null,
        searchedAt: '2026-12-30T21:15:00.000Z',
      }),
    )

    expect(isOk(result)).toBe(true)
    if (!isOk(result)) return
    const [mail] = result.value.emails
    expect(mail.html).toContain('não informado')
    expect(mail.html).toContain('nenhuma encontrada')
    expect(mail.html).toContain('por transporte')
  })

  it('returns err(InvalidFormPayloadError) when required fields are invalid', async () => {
    const result = await strategy.buildDispatch(makeEvent({ email: 123 }))

    expect(isErr(result)).toBe(true)
    if (!isErr(result)) return
    expect(result.error).toBeInstanceOf(InvalidFormPayloadError)
  })
})
