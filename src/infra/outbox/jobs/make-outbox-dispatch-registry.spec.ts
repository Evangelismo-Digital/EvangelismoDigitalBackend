import { describe, expect, it } from 'vitest'
import { isOk } from '@common/utils/result'
import { UnknownOutboxEventTypeError } from '@infra/outbox/errors/unknown-outbox-event-type-error'
import { channelOfEventType, OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'
import { anOutboxEvent } from '../../../testing/an-outbox-event'
import { makeOutboxDispatchStrategyRegistry } from './make-outbox-dispatch-registry'

/** A payload every strategy accepts. */
const payload = {
  name: 'Ana',
  lastName: 'Lima',
  email: 'ana@example.com',
  decisaoPorCristo: false,
  cep: '24020085',
  mode: 'pedestrian',
  token: 'raw-token',
}

describe('makeOutboxDispatchStrategyRegistry', () => {
  it.each([
    [OUTBOX_EVENT_TYPES.FORM_VISITOR_EMAIL_REQUESTED, 'brevo', 'contact'],
    [OUTBOX_EVENT_TYPES.FORM_STAFF_EMAIL_REQUESTED, 'cloudflare-worker', 'contact'],
    [OUTBOX_EVENT_TYPES.CHURCH_SEARCH_LEAD_CREATED, 'cloudflare-worker', 'church-search'],
    [OUTBOX_EVENT_TYPES.PASSWORD_RESET_REQUESTED, 'brevo', 'password-reset'],
  ])('turns %s into one e-mail through %s', async (type, channel, content) => {
    const strategy = makeOutboxDispatchStrategyRegistry().resolve(type)
    if (!isOk(strategy)) throw strategy.error
    const plan = await strategy.value.buildDispatch(anOutboxEvent({ type, payload, expiresAt: new Date() }))
    if (!isOk(plan)) throw plan.error

    expect(plan.value.email).toMatchObject({ channel, context: { type: content } })
    // The recovery cycle reads the channel from the type alone: the two must never disagree.
    expect(channelOfEventType(type)).toBe(channel)
  })

  it('does not know any other type', () => {
    expect(makeOutboxDispatchStrategyRegistry().resolve('SomethingElse')).toMatchObject({
      success: false,
      error: expect.any(UnknownOutboxEventTypeError) as unknown,
    })
    expect(channelOfEventType('SomethingElse')).toBeUndefined()
  })
})
