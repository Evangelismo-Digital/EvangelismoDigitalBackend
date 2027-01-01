import { describe, it, expect } from 'vitest'
import { PasswordResetDispatchStrategy } from './password-reset-dispatch.strategy'
import { IOutboxEvent } from '@infra/outbox/repositories/outbox-repository.interface'
import { isOk, isErr } from '@common/utils/result'
import { InvalidPasswordResetPayloadError } from '@modules/auth/errors/invalid-password-reset-payload-error'
import { EMAIL_CONSTANTS } from '@common/messages/constants/email/email'
import { PASSWORD_RESET_CONSTANTS } from '@common/messages/constants/auth/password-reset'
import { anOutboxEvent } from '../../../testing/an-outbox-event'

const expiresAt = new Date(Date.now() + 15 * 60 * 1000)

function makeEvent(payload: Record<string, unknown>): IOutboxEvent {
  return anOutboxEvent({ type: 'PasswordResetRequested', payload, expiresAt })
}

const basePayload = {
  userPublicId: 'user-1',
  name: 'João',
  email: 'joao@test.com',
  token: 'token-cru-abc123',
  tokenExpiresAt: expiresAt.toISOString(),
}

describe('PasswordResetDispatchStrategy', async () => {
  const strategy = new PasswordResetDispatchStrategy()

  it('async monta um único e-mail para o usuário, sem cópia para a equipe', async () => {
    const result = await strategy.buildDispatch(makeEvent(basePayload))

    expect(isOk(result)).toBe(true)
    if (!isOk(result)) return

    const { email } = result.value
    expect(email.to).toBe('joao@test.com')
    expect(email.channel).toBe('brevo')
    // Marks it as asked for, so an old spam complaint does not lock the person out.
    expect(email.requestedByRecipient).toBe(true)
    expect(email.subject).toBe(EMAIL_CONSTANTS.PASSWORD_RECOVERY_SUBJECT)
    expect(email.context).toEqual({ type: 'password-reset', recipient: 'user' })
  })

  it('async o link do e-mail carrega o token cru do payload', async () => {
    const result = await strategy.buildDispatch(makeEvent(basePayload))

    expect(isOk(result)).toBe(true)
    if (!isOk(result)) return

    const { email } = result.value
    expect(email.message).toContain('token-cru-abc123')
    expect(email.html).toContain('token-cru-abc123')
  })

  it('async define jobOptions com orçamento de retry dentro da janela do token (3 × 30s fixo)', async () => {
    const result = await strategy.buildDispatch(makeEvent(basePayload))

    expect(isOk(result)).toBe(true)
    if (!isOk(result)) return

    expect(result.value.jobOptions).toEqual({
      attempts: PASSWORD_RESET_CONSTANTS.JOB_ATTEMPTS,
      backoff: { type: 'fixed', delay: PASSWORD_RESET_CONSTANTS.JOB_BACKOFF_DELAY_MS },
    })
  })

  it.each([
    ['from the event', new Date('2027-01-01T15:30:00Z'), '2027-01-01T18:00:00Z', '12:30'],
    ['from the payload when the event has none', undefined, '2027-01-01T18:00:00Z', '15:00'],
  ])('tells until when the link works, in Brasília time, %s', async (_source, expiresAt, tokenExpiresAt, time) => {
    const event = { ...makeEvent({ ...basePayload, tokenExpiresAt }), expiresAt }

    expect(await strategy.buildDispatch(event)).toMatchObject({
      value: { email: { message: expect.stringContaining(time) as string } },
    })
  })

  it.each(['name', 'email', 'token'] as const)(
    'campo obrigatório ausente (%s): retorna err(InvalidPasswordResetPayloadError)',
    async (field) => {
      const payload: Record<string, unknown> = { ...basePayload }
      delete payload[field]

      const result = await strategy.buildDispatch(makeEvent(payload))

      expect(isErr(result)).toBe(true)
      if (!isErr(result)) return
      expect(result.error).toBeInstanceOf(InvalidPasswordResetPayloadError)
      expect(result.error.body.message).toContain(`payload.${field}`)
    },
  )

  it('async campo com tipo errado (token numérico): retorna err', async () => {
    const result = await strategy.buildDispatch(makeEvent({ ...basePayload, token: 12345 }))

    expect(isErr(result)).toBe(true)
  })

  it('async campo string vazia: retorna err', async () => {
    const result = await strategy.buildDispatch(makeEvent({ ...basePayload, email: '' }))

    expect(isErr(result)).toBe(true)
  })
})
