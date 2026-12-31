import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyReply } from 'fastify'
import { err, ok } from '@common/utils/result'
import { HTTP_STATUS } from '@common/constants/http-status'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { IOutboxEventStatus, type IOutboxEvent } from '@infra/outbox/repositories/outbox-repository.interface'
import type { ZodRequest } from '@common/types/zod-request'
import type { churchSearchLeadBodySchema } from '@modules/churches/dto/church-search-lead.dto'

const { mockExecute, mockEnqueueOutboxDispatch, mockMapError } = vi.hoisted(() => ({
  mockExecute: vi.fn(),
  mockEnqueueOutboxDispatch: vi.fn(),
  mockMapError: vi.fn(),
}))

vi.mock('@modules/churches/factories/make-register-church-search-lead.service', () => ({
  makeRegisterChurchSearchLeadUseCase: () => ({ execute: mockExecute }),
}))

vi.mock('@infra/outbox/queue/outbox-dispatch-queue', () => ({
  enqueueOutboxDispatch: mockEnqueueOutboxDispatch,
}))

vi.mock('@common/filters/http-error-mapper', () => ({
  HttpErrorMapper: { map: mockMapError },
}))

import { registerChurchSearchLead } from './register-church-search-lead.controller'

function createMockReply() {
  const send = vi.fn().mockImplementation((payload: unknown) => payload)
  const code = vi.fn().mockReturnValue({ send })
  return {
    reply: { code, send } as unknown as FastifyReply,
    code,
    send,
  }
}

describe('registerChurchSearchLead controller', () => {
  const body = {
    email: 'maria@example.com',
    phone: '21987654321',
    cep: '24020085',
    mode: 'pedestrian' as const,
    nearestChurchName: 'Igreja Batista Central',
  }

  const outboxEvent: IOutboxEvent = {
    id: 1,
    publicId: '01a2c8e7-2914-724c-878b-f907d47e278c',
    type: 'ChurchSearchLeadCreated',
    status: IOutboxEventStatus.PENDING,
    payload: body,
    attempts: 0,
    occurredAt: new Date('2026-12-30T21:15:00.000Z'),
    sendingAt: undefined,
    expiresAt: undefined,
    pendingRecipients: [],
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('registers lead, enqueues outbox dispatch, and replies 202 { ok: true }', async () => {
    mockExecute.mockResolvedValueOnce(ok(outboxEvent))
    const { reply, code, send } = createMockReply()
    const request = { body } as unknown as ZodRequest<{ body: typeof churchSearchLeadBodySchema }>

    const response = await registerChurchSearchLead(request, reply)

    expect(mockExecute).toHaveBeenCalledExactlyOnceWith(body)
    expect(mockEnqueueOutboxDispatch).toHaveBeenCalledExactlyOnceWith(outboxEvent)
    expect(mockMapError).not.toHaveBeenCalled()
    expect(code).toHaveBeenCalledExactlyOnceWith(HTTP_STATUS.ACCEPTED)
    expect(send).toHaveBeenCalledExactlyOnceWith({ ok: true })
    expect(response).toEqual({ ok: true })
  })

  it('maps domain/infra errors via HttpErrorMapper without enqueueing outbox dispatch', async () => {
    const failure = new DatabaseQueryError(new Error('db failed'))
    mockExecute.mockResolvedValueOnce(err(failure))
    const mappedReply = { error: 'mapped' }
    mockMapError.mockReturnValueOnce(mappedReply)

    const { reply, code } = createMockReply()
    const request = { body } as unknown as ZodRequest<{ body: typeof churchSearchLeadBodySchema }>

    const response = await registerChurchSearchLead(request, reply)

    expect(mockMapError).toHaveBeenCalledExactlyOnceWith(failure, reply)
    expect(mockEnqueueOutboxDispatch).not.toHaveBeenCalled()
    expect(code).not.toHaveBeenCalled()
    expect(response).toBe(mappedReply)
  })
})
