import { describe, it, expect } from 'vitest'
import { ChurchSearchLeadDispatchStrategy } from './church-search-lead-dispatch.strategy'
import { IOutboxEvent } from '@infra/outbox/repositories/outbox-repository.interface'
import { isOk, isErr } from '@common/utils/result'
import { InvalidFormPayloadError } from '@modules/forms/errors/invalid-form-payload-error'
import { STAFF_LIST } from '@infra/mail/interfaces/mail-sender.interface'
import { anOutboxEvent } from '../../../testing/an-outbox-event'

function makeEvent(payload: Record<string, unknown>, publicId = '01a2c8e7-2914-724c-878b-f907d47e278c'): IOutboxEvent {
  return anOutboxEvent({ publicId, type: 'ChurchSearchLeadCreated', payload })
}

describe('ChurchSearchLeadDispatchStrategy', () => {
  const strategy = new ChurchSearchLeadDispatchStrategy()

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
    const mail = result.value.email
    expect(mail.to).toBe(STAFF_LIST)
    expect(mail.replyTo).toBe('maria@email.com')
    expect(mail.channel).toBe('cloudflare-worker')
    expect(mail.subject).toBe('[Busca de Igreja] CEP 24020-085 — #7E278C')
    expect(mail.context).toEqual({ type: 'church-search', recipient: 'internal' })
    expect(mail.html).toContain('Igreja Batista Central')
    expect(mail.html).toContain('(21) 98765-4321')
    expect(mail.html).toContain('a pé')
    expect(mail.message).toBe(
      [
        'Nova busca de igreja pelo site ApologetIA:',
        '',
        'Email: maria@email.com',
        'Telefone: (21) 98765-4321',
        'CEP: 24020-085',
        'Como vai: a pé',
        'Igreja mais próxima: Igreja Batista Central',
        'Data/Hora (BRT): 30/12/2026, 18:15:00',
      ].join('\n'),
    )
  })

  it('trims padded fields, formats hyphenated and non-8-digit CEPs, and falls back to occurredAt for non-string or invalid searchedAt', async () => {
    const hyphenated = await strategy.buildDispatch(
      makeEvent({
        email: '  maria@email.com  ',
        phone: '  21987654321  ',
        cep: '24020-085',
        mode: 'pedestrian',
        nearestChurchName: '  Igreja Central  ',
        searchedAt: '2026-06-15T15:30:45.000Z',
      }),
    )

    expect(isOk(hyphenated)).toBe(true)
    if (!isOk(hyphenated)) return
    expect(hyphenated.value.email.replyTo).toBe('maria@email.com')
    expect(hyphenated.value.email.subject).toBe('[Busca de Igreja] CEP 24020-085 — #7E278C')
    expect(hyphenated.value.email.message).toContain('Email: maria@email.com')
    expect(hyphenated.value.email.message).toContain('Igreja mais próxima: Igreja Central')
    expect(hyphenated.value.email.message).toContain('Data/Hora (BRT): 15/06/2026, 12:30:45')

    const nonEightDigit = await strategy.buildDispatch(
      makeEvent({
        email: 'maria@email.com',
        cep: '  24020  ',
        mode: 'transport',
        searchedAt: 12345,
      }),
    )

    expect(isOk(nonEightDigit)).toBe(true)
    if (!isOk(nonEightDigit)) return
    expect(nonEightDigit.value.email.message).toContain('CEP: 24020\n')
    expect(nonEightDigit.value.email.message).toContain('Data/Hora (BRT): 30/12/2026, 18:15:00')

    const invalidDate = await strategy.buildDispatch(
      makeEvent({
        email: 'maria@email.com',
        cep: '24020085',
        mode: 'transport',
        searchedAt: 'not-a-date',
      }),
    )

    expect(isOk(invalidDate)).toBe(true)
    if (!isOk(invalidDate)) return
    expect(invalidDate.value.email.message).toContain('Data/Hora (BRT): 30/12/2026, 18:15:00')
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
    expect(first.value.email.subject).toBe('[Busca de Igreja] CEP 24020-085 — #7E278C')
    expect(second.value.email.subject).toBe('[Busca de Igreja] CEP 24020-085 — #AB1234')
    expect(first.value.email.subject).not.toBe(second.value.email.subject)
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
    const mail = result.value.email
    expect(mail.html).toContain('não informado')
    expect(mail.html).toContain('nenhuma encontrada')
    expect(mail.html).toContain('por transporte')
  })

  it('returns err(InvalidFormPayloadError) naming the offending field when email, cep, or mode are invalid', async () => {
    const badEmail = await strategy.buildDispatch(makeEvent({ email: '   ', cep: '24020085', mode: 'pedestrian' }))
    expect(isErr(badEmail)).toBe(true)
    if (isErr(badEmail)) {
      expect(badEmail.error).toBeInstanceOf(InvalidFormPayloadError)
      expect(badEmail.error.message).toContain("'churchSearch.email'")
    }

    const badCep = await strategy.buildDispatch(makeEvent({ email: 'a@b.com', cep: '   ', mode: 'pedestrian' }))
    expect(isErr(badCep)).toBe(true)
    if (isErr(badCep)) {
      expect(badCep.error).toBeInstanceOf(InvalidFormPayloadError)
      expect(badCep.error.message).toContain("'churchSearch.cep'")
    }

    const badMode = await strategy.buildDispatch(makeEvent({ email: 'a@b.com', cep: '24020085', mode: 'car' }))
    expect(isErr(badMode)).toBe(true)
    if (isErr(badMode)) {
      expect(badMode.error).toBeInstanceOf(InvalidFormPayloadError)
      expect(badMode.error.message).toContain("'churchSearch.mode'")
    }
  })
})
