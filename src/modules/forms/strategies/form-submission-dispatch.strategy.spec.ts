import { describe, it, expect, vi, beforeEach } from 'vitest'
import { FormSubmissionDispatchStrategy } from './form-submission-dispatch.strategy'
import { ContactEmailStrategy } from './contact-email.strategy'
import { DecisionForChristEmailStrategy } from './decision-for-christ-email.strategy'
import { resolveStaffRecipient } from './form-payload-fields'
import { IOutboxEvent, IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { isOk, isErr, err } from '@common/utils/result'
import { InvalidFormPayloadError } from '@modules/forms/errors/invalid-form-payload-error'
import { env } from '@config/env/index'

function makeEvent(payload: Record<string, unknown>, publicId = '01a2c8e7-2914-724c-878b-f907d447e278'): IOutboxEvent {
  return {
    id: 1,
    publicId,
    type: 'FormSubmissionCreated',
    status: IOutboxEventStatus.PENDING,
    payload,
    attempts: 0,
    occurredAt: new Date(),
    sendingAt: undefined,
    expiresAt: undefined,
    pendingRecipients: [],
  }
}

const basePayload = {
  name: 'João',
  lastName: 'Silva',
  email: 'joao@test.com',
  decisaoPorCristo: false,
}

describe('resolveStaffRecipient', () => {
  it('returns the explicit trimmed staff email when provided', () => {
    expect(resolveStaffRecipient('  equipe@apologetia.com.br  ')).toBe('equipe@apologetia.com.br')
  })

  it('falls back to ADMIN_EMAIL when blank or omitted and STAFF_EMAIL is unset', () => {
    expect(resolveStaffRecipient('   ')).toBe(env.ADMIN_EMAIL)
  })
})

describe('FormSubmissionDispatchStrategy', async () => {
  let strategy: FormSubmissionDispatchStrategy

  beforeEach(() => {
    vi.restoreAllMocks()
    strategy = new FormSubmissionDispatchStrategy('equipe@apologetia.com.br')
  })

  it('async monta exatamente dois e-mails (usuário + equipe única) sem jobOptions (defaults da fila)', async () => {
    const result = await strategy.buildDispatch(makeEvent(basePayload))

    expect(isOk(result)).toBe(true)
    if (!isOk(result)) return
    expect(result.value.emails).toHaveLength(2)
    expect(result.value.emails.map((e) => e.to)).toEqual(['joao@test.com', 'equipe@apologetia.com.br'])
    expect(result.value.jobOptions).toBeUndefined()
  })

  it('async gera assunto único [Contato] com protocolo determinístico e Reply-To do visitante', async () => {
    const first = await strategy.buildDispatch(makeEvent(basePayload, '01a2c8e7-2914-724c-878b-f907d447e278'))
    const second = await strategy.buildDispatch(makeEvent(basePayload, '01a2c8e7-2914-724c-878b-f907d49f3a12'))

    expect(isOk(first) && isOk(second)).toBe(true)
    if (!isOk(first) || !isOk(second)) return

    const staffFirst = first.value.emails[1]
    const staffSecond = second.value.emails[1]
    expect(staffFirst.subject).toBe('[Contato] João Silva — #47E278')
    expect(staffSecond.subject).toBe('[Contato] João Silva — #9F3A12')
    expect(staffFirst.subject).not.toBe(staffSecond.subject)
    expect(staffFirst.replyTo).toBe('joao@test.com')
  })

  it('async gera assunto único [Decisão] com protocolo determinístico e Reply-To do visitante', async () => {
    const result = await strategy.buildDispatch(
      makeEvent({ ...basePayload, decisaoPorCristo: true }, '01a2c8e7-2914-724c-878b-f907d44c91a2'),
    )

    expect(isOk(result)).toBe(true)
    if (!isOk(result)) return
    const staffMail = result.value.emails[1]
    expect(staffMail.subject).toBe('[Decisão] João Silva — #4C91A2')
    expect(staffMail.replyTo).toBe('joao@test.com')
  })

  it('async roteia decisaoPorCristo=true para DecisionForChristEmailStrategy', async () => {
    const decisionSpy = vi.spyOn(DecisionForChristEmailStrategy.prototype, 'buildUserEmail')
    const contactSpy = vi.spyOn(ContactEmailStrategy.prototype, 'buildUserEmail')

    await strategy.buildDispatch(makeEvent({ ...basePayload, decisaoPorCristo: true }))

    expect(decisionSpy).toHaveBeenCalledOnce()
    expect(contactSpy).not.toHaveBeenCalled()
  })

  it('async roteia decisaoPorCristo=false para ContactEmailStrategy', async () => {
    const decisionSpy = vi.spyOn(DecisionForChristEmailStrategy.prototype, 'buildUserEmail')
    const contactSpy = vi.spyOn(ContactEmailStrategy.prototype, 'buildUserEmail')

    await strategy.buildDispatch(makeEvent(basePayload))

    expect(contactSpy).toHaveBeenCalledOnce()
    expect(decisionSpy).not.toHaveBeenCalled()
  })

  it('async payload inválido (email ausente): propaga err(InvalidFormPayloadError)', async () => {
    const result = await strategy.buildDispatch(makeEvent({ name: 'João', decisaoPorCristo: false }))

    expect(isErr(result)).toBe(true)
    if (!isErr(result)) return
    expect(result.error).toBeInstanceOf(InvalidFormPayloadError)
  })

  it('async falha no e-mail da equipe: propaga o err sem montar o plano', async () => {
    const staffError = new InvalidFormPayloadError('form.lastName')
    vi.spyOn(ContactEmailStrategy.prototype, 'buildStaffEmail').mockResolvedValueOnce(err(staffError))

    const result = await strategy.buildDispatch(makeEvent(basePayload))

    expect(isErr(result)).toBe(true)
    if (!isErr(result)) return
    expect(result.error).toBe(staffError)
  })
})
