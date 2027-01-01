import { describe, it, expect } from 'vitest'
import { OutboxDispatchStrategyRegistry } from './outbox-dispatch-strategy-registry'
import { UnknownOutboxEventTypeError } from '@infra/outbox/errors/unknown-outbox-event-type-error'
import { IOutboxDispatchStrategy } from '@infra/outbox/interfaces/outbox-dispatch-strategy.interface'
import { isOk, isErr, ok } from '@common/utils/result'

const stubStrategy: IOutboxDispatchStrategy = {
  buildDispatch: async () => ok({ email: { to: '', channel: 'brevo', subject: '', message: '', html: '' } }),
}

describe('OutboxDispatchStrategyRegistry', () => {
  it('resolve retorna a estratégia registrada para o tipo', () => {
    const registry = new OutboxDispatchStrategyRegistry([['FormVisitorEmailRequested', stubStrategy]])

    const result = registry.resolve('FormVisitorEmailRequested')

    expect(isOk(result)).toBe(true)
    if (!isOk(result)) return
    expect(result.value).toBe(stubStrategy)
  })

  it('resolve retorna err(UnknownOutboxEventTypeError) para tipo não registrado', () => {
    const registry = new OutboxDispatchStrategyRegistry([['FormVisitorEmailRequested', stubStrategy]])

    const result = registry.resolve('TipoInexistente')

    expect(isErr(result)).toBe(true)
    if (!isErr(result)) return
    expect(result.error).toBeInstanceOf(UnknownOutboxEventTypeError)
    expect(result.error.body.message).toContain('TipoInexistente')
  })
})
