import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isOk, type Result } from '@common/utils/result'
import type { AppError } from '@common/errors/app-error'
import { STAFF_LIST } from '@infra/mail/interfaces/mail-sender.interface'
import type { IOutboxDispatchPlan } from '@infra/outbox/interfaces/outbox-dispatch-strategy.interface'
import { InvalidFormPayloadError } from '@modules/forms/errors/invalid-form-payload-error'
import { anOutboxEvent } from '../../../testing/an-outbox-event'
import { FormStaffEmailDispatchStrategy, FormVisitorEmailDispatchStrategy } from './form-email-dispatch.strategies'

const PUBLIC_ID = '01a2c8e7-2914-724c-878b-f907d447e278'
const contact = { name: 'João', lastName: 'Silva', email: 'joao@example.com', decisaoPorCristo: false }
const decision = { ...contact, decisaoPorCristo: true }

function planOf(result: Result<IOutboxDispatchPlan, AppError>): IOutboxDispatchPlan {
  if (!isOk(result)) throw result.error
  return result.value
}

beforeEach(() => {
  vi.restoreAllMocks()
})

describe('the visitor e-mail of a form', () => {
  const build = (payload: unknown) => new FormVisitorEmailDispatchStrategy().buildDispatch(anOutboxEvent({ payload }))

  it('goes to the visitor, through Brevo, with the retries of the queue', async () => {
    const plan = planOf(await build(contact))

    expect(plan.email).toMatchObject({ to: 'joao@example.com', channel: 'brevo', context: { type: 'contact' } })
    expect(plan.email.requestedByRecipient).toBeUndefined()
    expect(plan.jobOptions).toBeUndefined()
  })

  it('is about the decision when there was one', async () => {
    const { email } = planOf(await build(decision))

    expect(email.context).toMatchObject({ type: 'decision-for-Christ' })
    expect(email.subject).toContain('Parabéns pela sua decisão')
  })

  it('answers the error when the event has no address', async () => {
    const result = await build({ name: 'João', decisaoPorCristo: false })

    expect(result).toMatchObject({ success: false, error: expect.any(InvalidFormPayloadError) as unknown })
  })
})

describe('the staff e-mail of a form', () => {
  const build = (payload: unknown, publicId = PUBLIC_ID) =>
    new FormStaffEmailDispatchStrategy().buildDispatch(anOutboxEvent({ publicId, payload }))

  it('goes to the staff list, through the relay, and answers go to the visitor', async () => {
    const { email } = planOf(await build(contact))

    expect(email).toMatchObject({ to: STAFF_LIST, channel: 'cloudflare-worker', replyTo: 'joao@example.com' })
  })

  it('has a subject of its own for each event, so mail clients do not group them', async () => {
    const first = planOf(await build(contact))
    const second = planOf(await build(contact, '01a2c8e7-2914-724c-878b-f907d49f3a12'))

    expect(first.email.subject).toBe('[Contato] João Silva — #47E278')
    expect(second.email.subject).toBe('[Contato] João Silva — #9F3A12')
  })

  it('says it is a decision when there was one', async () => {
    const { email } = planOf(await build(decision))

    expect(email.subject).toBe('[Decisão] João Silva — #47E278')
  })

  it('answers the error when a decision has no last name', async () => {
    const result = await build({ name: 'João', email: 'joao@example.com', decisaoPorCristo: true })

    expect(result).toMatchObject({ success: false, error: expect.any(InvalidFormPayloadError) as unknown })
  })
})
