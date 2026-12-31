import type { FastifyReply, FastifyRequest } from 'fastify'
import { describe, expect, it, vi, beforeEach } from 'vitest'

const mockExecute = vi.fn()

vi.mock('@modules/churches/factories/make-find-nearest-churches.service', () => ({
  makeFindNearestChurchesUseCase: vi.fn(() => ({ execute: mockExecute })),
}))

vi.mock('@infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { findNearestChurches } from './find-nearest-churches.controller'
import { logger } from '@infra/logger'
import { Deadline } from '@common/utils/deadline'
import { ok, err } from '@common/utils/result'
import { InvalidCepError } from '@modules/churches/errors/invalid-cep-error'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { RoutingProfile } from '@common/types/routing-profile/routing-profile-enum'

const response = {
  nearestChurchesInfo: [],
  origin: { lat: -23.5505, lon: -46.6333 },
  totalFound: 0,
  precision: 'ROOFTOP',
  coordinatesProviderName: 'LocationIQ',
}

function makeRequest(deadline: Deadline, cep = '01310100', mode = RoutingProfile.PEDESTRIAN) {
  return { query: { cep, mode }, ip: '203.0.113.10', deadline } as any
}

function makeReply() {
  return { code: vi.fn().mockReturnThis(), send: vi.fn().mockReturnThis() } as unknown as FastifyReply
}

describe('findNearestChurches controller', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockExecute.mockResolvedValue(ok(response))
  })

  it('hands the request budget to the use-case', async () => {
    // The wiring that carries the whole deadline model across the HTTP
    // boundary. If it is dropped the budget silently stops applying, and
    // nothing else fails visibly.
    const deadline = Deadline.in(8_000)

    await findNearestChurches(makeRequest(deadline), makeReply())

    expect(mockExecute).toHaveBeenCalledWith({ cep: '01310100', profile: RoutingProfile.PEDESTRIAN, deadline })
  })

  it('hands the routing mode the client chose to the use-case', async () => {
    await findNearestChurches(makeRequest(Deadline.in(8_000), '01310100', RoutingProfile.TRANSPORT), makeReply())

    expect(mockExecute.mock.calls[0][0].profile).toBe(RoutingProfile.TRANSPORT)
  })

  it('passes the very deadline the plugin attached, not a fresh one', async () => {
    const deadline = Deadline.in(8_000)

    await findNearestChurches(makeRequest(deadline), makeReply())

    expect(mockExecute.mock.calls[0][0].deadline).toBe(deadline)
  })

  it('answers 200 with the use-case response formatted via ChurchPresenter on success', async () => {
    mockExecute.mockResolvedValueOnce(
      ok({
        ...response,
        nearestChurchesInfo: [
          {
            id: 42,
            publicId: 'church-42',
            name: 'Igreja Central',
            denomination: 'IPB',
            address: 'Rua Principal, 100',
            phone: '1133334444',
            email: 'contato@ipb.org.br',
            website: 'https://ipb.org.br',
            lat: -23.55,
            lon: -46.63,
            distanceKm: 1.5,
            distanceMeters: 1500,
          },
        ],
        totalFound: 1,
      }),
    )
    const reply = makeReply()

    await findNearestChurches(makeRequest(Deadline.none()), reply)

    expect(reply.code).toHaveBeenCalledWith(200)
    expect(reply.send).toHaveBeenCalledWith({
      ...response,
      nearestChurchesInfo: [
        {
          publicId: 'church-42',
          name: 'Igreja Central',
          denomination: 'IPB',
          address: 'Rua Principal, 100',
          phone: '1133334444',
          email: 'contato@ipb.org.br',
          website: 'https://ipb.org.br',
          lat: -23.55,
          lon: -46.63,
          distanceKm: 1.5,
          distanceMeters: 1500,
        },
      ],
      totalFound: 1,
    })
  })

  it('delegates a domain failure to the HTTP error mapper', async () => {
    mockExecute.mockResolvedValue(err(new InvalidCepError('01310100')))
    const reply = makeReply()

    await findNearestChurches(makeRequest(Deadline.none()), reply)

    expect(reply.code).toHaveBeenCalledWith(404)
    expect(reply.send).not.toHaveBeenCalledWith(response)
  })

  it('rethrows an infrastructure failure for the global handler to sanitize', async () => {
    // HttpErrorMapper only serializes DomainError; anything else must escape so
    // the error-handler plugin can strip its internals.
    mockExecute.mockResolvedValue(err(new DatabaseQueryError(new Error('connection reset'))))

    await expect(findNearestChurches(makeRequest(Deadline.none()), makeReply())).rejects.toBeInstanceOf(
      DatabaseQueryError,
    )
  })

  describe('request logging', () => {
    it('records the caller IP on the way in, for rate-limit and abuse triage', async () => {
      await findNearestChurches(makeRequest(Deadline.none()), makeReply())

      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ ip: '203.0.113.10', msg: expect.stringContaining('Cep') }),
      )
    })

    it('records the churches it answered with', async () => {
      await findNearestChurches(makeRequest(Deadline.none()), makeReply())

      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({
          nearestChurchesInfo: response.nearestChurchesInfo,
          msg: expect.stringContaining('sucesso'),
        }),
      )
    })
  })
})
