import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { err, isErr, isOk, ok } from '@common/utils/result'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'
import type { IOutboxEventRegistration } from '@infra/outbox/interfaces/outbox-event.interface'
import { IOutboxEventStatus, type IOutboxEvent } from '@infra/outbox/repositories/outbox-repository.interface'
import { RegisterChurchSearchLeadUseCase } from './register-church-search-lead.service'

const NOW = new Date('2026-12-30T21:15:00.000Z')

describe('RegisterChurchSearchLeadUseCase', () => {
  const register = vi.fn<IOutboxEventRegistration['register']>()
  const useCase = new RegisterChurchSearchLeadUseCase({ register })

  const outboxEvent: IOutboxEvent = {
    id: 1,
    publicId: '01a2c8e7-2914-724c-878b-f907d47e278c',
    type: OUTBOX_EVENT_TYPES.CHURCH_SEARCH_LEAD_CREATED,
    status: IOutboxEventStatus.PENDING,
    payload: {},
    attempts: 0,
    occurredAt: NOW,
    sendingAt: undefined,
    expiresAt: undefined,
    pendingRecipients: [],
  }

  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers({ now: NOW })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('registers a ChurchSearchLeadCreated outbox event including phone when provided', async () => {
    register.mockResolvedValueOnce(ok(outboxEvent))

    const result = await useCase.execute({
      email: 'maria@example.com',
      phone: '21987654321',
      cep: '24020085',
      mode: 'pedestrian',
      nearestChurchName: 'Igreja Batista Central',
    })

    expect(register).toHaveBeenCalledExactlyOnceWith({
      type: OUTBOX_EVENT_TYPES.CHURCH_SEARCH_LEAD_CREATED,
      payload: {
        email: 'maria@example.com',
        phone: '21987654321',
        cep: '24020085',
        mode: 'pedestrian',
        nearestChurchName: 'Igreja Batista Central',
        searchedAt: NOW.toISOString(),
      },
    })
    expect(isOk(result)).toBe(true)
    if (isOk(result)) {
      expect(result.value).toBe(outboxEvent)
    }
  })

  it('omits phone from the outbox payload when phone is absent', async () => {
    register.mockResolvedValueOnce(ok(outboxEvent))

    const result = await useCase.execute({
      email: 'joao@example.com',
      phone: undefined,
      cep: '24230100',
      mode: 'transport',
      nearestChurchName: null,
    })

    expect(register).toHaveBeenCalledExactlyOnceWith({
      type: OUTBOX_EVENT_TYPES.CHURCH_SEARCH_LEAD_CREATED,
      payload: {
        email: 'joao@example.com',
        cep: '24230100',
        mode: 'transport',
        nearestChurchName: null,
        searchedAt: NOW.toISOString(),
      },
    })
    const registeredPayload = register.mock.calls[0][0].payload
    expect(registeredPayload).not.toHaveProperty('phone')
    expect(isOk(result)).toBe(true)
  })

  it('propagates registration errors unchanged', async () => {
    const failure = new DatabaseQueryError(new Error('insert failed'))
    register.mockResolvedValueOnce(err(failure))

    const result = await useCase.execute({
      email: 'maria@example.com',
      phone: undefined,
      cep: '24020085',
      mode: 'pedestrian',
      nearestChurchName: null,
    })

    expect(isErr(result)).toBe(true)
    if (isErr(result)) {
      expect(result.error).toBe(failure)
    }
  })
})
