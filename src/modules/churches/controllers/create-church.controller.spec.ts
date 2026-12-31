import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyReply } from 'fastify'
import { err, ok } from '@common/utils/result'
import { HTTP_STATUS } from '@common/constants/http-status'
import { ChurchAlreadyExistsError } from '@modules/churches/errors/church-already-exists-error'
import { ChurchPresenter } from '@modules/churches/presenters/church.presenter'
import type { ZodRequest } from '@common/types/zod-request'
import type { createChurchBodySchema } from '@modules/churches/dto/create-church.dto'

const { mockExecute, mockLoggerInfo, mockMapError } = vi.hoisted(() => ({
  mockExecute: vi.fn(),
  mockLoggerInfo: vi.fn(),
  mockMapError: vi.fn(),
}))

vi.mock('@modules/churches/factories/make-create-church.service', () => ({
  makeCreateChurchUseCase: () => ({ execute: mockExecute }),
}))

vi.mock('@infra/logger', () => ({
  logger: { info: mockLoggerInfo },
}))

vi.mock('@common/filters/http-error-mapper', () => ({
  HttpErrorMapper: { map: mockMapError },
}))

import { createChurch } from './create-church.controller'

function createMockReply() {
  const send = vi.fn().mockImplementation((payload: unknown) => payload)
  const code = vi.fn().mockReturnValue({ send })
  return {
    reply: { code, send } as unknown as FastifyReply,
    code,
    send,
  }
}

describe('createChurch controller', () => {
  const body = {
    name: 'Igreja Batista Central',
    denomination: 'IPB',
    address: 'Rua da Conceição, 100 - Centro, Niterói - RJ',
    phone: '21999991234',
    email: 'contato@ipb.org.br',
    website: 'https://ipb.org.br',
    lat: -22.8968,
    lon: -43.1234,
  }

  const createdChurch = {
    id: 1,
    publicId: '0197f9cb-e9dd-72f2-8bea-863124fbec4c',
    name: body.name,
    denomination: body.denomination,
    address: body.address,
    phone: body.phone,
    email: body.email,
    website: body.website,
    sourceUrl: null,
    sourceId: null,
    lat: body.lat,
    lon: body.lon,
    geog: '0101',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('creates church, logs lifecycle events, sanitizes response, and replies 201', async () => {
    mockExecute.mockResolvedValueOnce(ok(createdChurch))
    const { reply, code, send } = createMockReply()
    const request = { body } as unknown as ZodRequest<{ body: typeof createChurchBodySchema }>

    const response = await createChurch(request, reply)
    const expectedSanitized = ChurchPresenter.toHTTP(createdChurch)

    expect(mockExecute).toHaveBeenCalledExactlyOnceWith(body)
    expect(mockLoggerInfo).toHaveBeenCalledTimes(2)
    expect(mockLoggerInfo).toHaveBeenNthCalledWith(1, { msg: 'Criando uma nova igreja' })
    expect(mockLoggerInfo).toHaveBeenNthCalledWith(2, {
      msg: 'Igreja criada com sucesso',
      church: expectedSanitized,
    })
    expect(mockMapError).not.toHaveBeenCalled()
    expect(code).toHaveBeenCalledExactlyOnceWith(HTTP_STATUS.CREATED)
    expect(send).toHaveBeenCalledExactlyOnceWith({ church: expectedSanitized })
    expect(response).toEqual({ church: expectedSanitized })
  })

  it('maps use-case error via HttpErrorMapper and skips success log and 201 reply', async () => {
    const failure = new ChurchAlreadyExistsError()
    mockExecute.mockResolvedValueOnce(err(failure))
    const mappedReply = { statusCode: 409 }
    mockMapError.mockReturnValueOnce(mappedReply)

    const { reply, code } = createMockReply()
    const request = { body } as unknown as ZodRequest<{ body: typeof createChurchBodySchema }>

    const response = await createChurch(request, reply)

    expect(mockLoggerInfo).toHaveBeenCalledExactlyOnceWith({ msg: 'Criando uma nova igreja' })
    expect(mockMapError).toHaveBeenCalledExactlyOnceWith(failure, reply)
    expect(code).not.toHaveBeenCalled()
    expect(response).toBe(mappedReply)
  })
})
