import { type IOutboxEvent, IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'

/** A waiting event, never tried, as the repository answers it. */
export function anOutboxEvent(overrides: Partial<IOutboxEvent> = {}): IOutboxEvent {
  return {
    id: 1,
    publicId: '01a2c8e7-2914-724c-878b-f907d447e278',
    type: 'FormVisitorEmailRequested',
    status: IOutboxEventStatus.PENDING,
    payload: { name: 'João', email: 'joao@example.com', decisaoPorCristo: false },
    attempts: 0,
    dispatchVersion: 0,
    occurredAt: new Date('2026-12-30T21:15:00.000Z'),
    ...overrides,
  }
}
