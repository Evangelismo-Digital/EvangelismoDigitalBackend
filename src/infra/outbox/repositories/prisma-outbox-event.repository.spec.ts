import { vi, describe, it, expect, beforeEach } from 'vitest'

// Evita instanciar o PrismaClient real ao importar DatabaseContext
vi.mock('@infra/database/prisma', () => ({ prisma: {} }))

import { Prisma } from '@prisma/client'
import { PrismaOutboxRepository } from './prisma-outbox-event.repository'
import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { isErr, isOk } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { InfrastructureError } from '@common/errors/infrastructure-error'

class MappedTestError extends InfrastructureError {
  constructor() {
    super({ code: 'MAPPED_TEST_ERROR', message: 'erro mapeado' })
  }
}

function makePrismaError(code: string) {
  return new Prisma.PrismaClientKnownRequestError('erro do prisma', {
    code,
    clientVersion: '7.0.0',
  })
}

describe('PrismaOutboxRepository', () => {
  const createMock = vi.fn()
  const deleteMock = vi.fn()
  const deleteManyMock = vi.fn()
  const updateMock = vi.fn()
  const updateManyMock = vi.fn()
  const findManyMock = vi.fn()
  const findFirstMock = vi.fn()
  const findUniqueMock = vi.fn()
  const countMock = vi.fn()

  const dbContext = {
    client: {
      outboxEvent: {
        create: createMock,
        delete: deleteMock,
        deleteMany: deleteManyMock,
        update: updateMock,
        updateMany: updateManyMock,
        findMany: findManyMock,
        findFirst: findFirstMock,
        findUnique: findUniqueMock,
        count: countMock,
      },
    },
  } as unknown as DatabaseContext

  const domainMap = vi.fn(() => new MappedTestError())
  const domainMapperStub = { map: domainMap } as unknown as PrismaErrorMapper<AppError>
  const map = vi.fn(() => new MappedTestError())
  const mapperStub = { map } as unknown as PrismaErrorMapper<AppError>

  let repository: PrismaOutboxRepository

  beforeEach(() => {
    vi.clearAllMocks()
    repository = new PrismaOutboxRepository(dbContext, domainMapperStub, mapperStub)
  })

  describe('delete (idempotência P2025)', () => {
    it('trata P2025 (linha já removida) como sucesso, sem passar pelo mapper', async () => {
      deleteMock.mockRejectedValueOnce(makePrismaError('P2025'))

      const result = await repository.delete('public-id')

      expect(deleteMock).toHaveBeenCalledWith({ where: { publicId: 'public-id' } })
      expect(isOk(result)).toBe(true)
      expect(map).not.toHaveBeenCalled()
    })

    it('mapeia outros erros conhecidos do Prisma (ex: P2002) para err', async () => {
      deleteMock.mockRejectedValueOnce(makePrismaError('P2002'))

      const result = await repository.delete('public-id')

      expect(isErr(result)).toBe(true)
      expect(map).toHaveBeenCalledOnce()
    })

    it('mapeia erros não-Prisma para err', async () => {
      deleteMock.mockRejectedValueOnce(new Error('rede caiu'))

      const result = await repository.delete('public-id')

      expect(isErr(result)).toBe(true)
      expect(map).toHaveBeenCalledOnce()
    })

    it('sucesso da deleção retorna ok', async () => {
      deleteMock.mockResolvedValueOnce({})

      const result = await repository.delete('public-id')

      expect(deleteMock).toHaveBeenCalledWith({ where: { publicId: 'public-id' } })
      expect(isOk(result)).toBe(true)
    })
  })

  describe('updateStatus (semântica por status)', () => {
    it('SENDING seta sendingAt e incrementa attempts', async () => {
      updateMock.mockResolvedValueOnce({})

      await repository.updateStatus('public-id', IOutboxEventStatus.SENDING)

      expect(updateMock).toHaveBeenCalledWith({
        where: { publicId: 'public-id' },
        data: {
          status: IOutboxEventStatus.SENDING,
          sendingAt: expect.any(Date),
          attempts: { increment: 1 },
        },
      })
    })

    it('PENDING limpa sendingAt e não toca em attempts', async () => {
      updateMock.mockResolvedValueOnce({})

      await repository.updateStatus('public-id', IOutboxEventStatus.PENDING)

      expect(updateMock).toHaveBeenCalledWith({
        where: { publicId: 'public-id' },
        data: {
          status: IOutboxEventStatus.PENDING,
          sendingAt: null,
        },
      })
    })

    it('FAILED limpa sendingAt, grava failedAt e não toca em attempts', async () => {
      updateMock.mockResolvedValueOnce({})

      await repository.updateStatus('public-id', IOutboxEventStatus.FAILED)

      expect(updateMock).toHaveBeenCalledWith({
        where: { publicId: 'public-id' },
        data: {
          status: IOutboxEventStatus.FAILED,
          sendingAt: null,
          failedAt: expect.any(Date),
        },
      })
    })

    it('erro do banco vira err via mapper', async () => {
      updateMock.mockRejectedValueOnce(makePrismaError('P2025'))

      const result = await repository.updateStatus('public-id', IOutboxEventStatus.PENDING)

      expect(isErr(result)).toBe(true)
      expect(map).toHaveBeenCalledOnce()
    })
  })

  describe('updatePendingRecipients', () => {
    it('atualiza a coluna pendingRecipients filtrada por publicId', async () => {
      updateMock.mockResolvedValueOnce({})

      const result = await repository.updatePendingRecipients('public-id', ['staff@test.com'])

      expect(updateMock).toHaveBeenCalledWith({
        where: { publicId: 'public-id' },
        data: { pendingRecipients: ['staff@test.com'] },
      })
      expect(isOk(result)).toBe(true)
    })

    it('erro do banco vira err via mapper', async () => {
      updateMock.mockRejectedValueOnce(makePrismaError('P2025'))

      const result = await repository.updatePendingRecipients('public-id', ['a@test.com'])

      expect(isErr(result)).toBe(true)
      expect(map).toHaveBeenCalledOnce()
    })
  })

  describe('findStuck', () => {
    it('filtra SENDING com sendingAt <= corte, mapeia entidades e aplica o limite (take)', async () => {
      const occurredAt = new Date('2026-12-30T10:00:00.000Z')
      const sendingAt = new Date('2026-12-30T10:01:00.000Z')
      findManyMock.mockResolvedValueOnce([
        {
          id: 7,
          publicId: 'stuck-1',
          type: 'FormSubmissionCreated',
          status: IOutboxEventStatus.SENDING,
          payload: { name: 'Ana' },
          attempts: 2,
          dispatchVersion: 4,
          occurredAt,
          sendingAt,
          nextAttemptAt: null,
          failedAt: null,
          expiresAt: null,
          lastErrorCode: 'TRANSIENT_RETRY',
          pendingRecipients: ['user'],
          permanentRecipientKeys: ['staff'],
        },
      ])
      const cutoff = new Date()

      const result = await repository.findStuck(cutoff, 50)

      expect(findManyMock).toHaveBeenCalledWith({
        where: {
          status: IOutboxEventStatus.SENDING,
          sendingAt: { lte: cutoff },
        },
        orderBy: { sendingAt: 'asc' },
        take: 50,
      })
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toEqual([
        {
          id: 7,
          publicId: 'stuck-1',
          type: 'FormSubmissionCreated',
          status: IOutboxEventStatus.SENDING,
          payload: { name: 'Ana' },
          attempts: 2,
          dispatchVersion: 4,
          occurredAt,
          sendingAt,
          nextAttemptAt: undefined,
          failedAt: undefined,
          expiresAt: undefined,
          lastErrorCode: 'TRANSIENT_RETRY',
          pendingRecipients: ['user'],
          permanentRecipientKeys: ['staff'],
        },
      ])
    })

    it('mapeia falhas de banco para err via infraErrorMapper', async () => {
      findManyMock.mockRejectedValueOnce(new Error('db down'))

      const result = await repository.findStuck(new Date(), 50)

      expect(isErr(result)).toBe(true)
      expect(map).toHaveBeenCalledOnce()
    })
  })

  describe('toEntity e findPending', () => {
    it('busca PENDING ordenado por occurredAt asc com take e mapeia campos opcionais nulos', async () => {
      const occurredAt = new Date('2026-12-30T10:00:00.000Z')
      findManyMock.mockResolvedValueOnce([
        {
          id: 1,
          publicId: 'public-id',
          type: 'FormSubmissionCreated',
          status: 'PENDING',
          payload: {},
          attempts: 3,
          occurredAt,
          sendingAt: null,
          nextAttemptAt: null,
          failedAt: null,
          expiresAt: null,
          lastErrorCode: null,
          pendingRecipients: ['staff@test.com'],
        },
      ])

      const result = await repository.findPending(10)

      expect(findManyMock).toHaveBeenCalledWith({
        where: { status: IOutboxEventStatus.PENDING },
        orderBy: { occurredAt: 'asc' },
        take: 10,
      })
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value[0]).toEqual({
        id: 1,
        publicId: 'public-id',
        type: 'FormSubmissionCreated',
        status: IOutboxEventStatus.PENDING,
        payload: {},
        attempts: 3,
        dispatchVersion: 0,
        occurredAt,
        sendingAt: undefined,
        nextAttemptAt: undefined,
        failedAt: undefined,
        expiresAt: undefined,
        lastErrorCode: undefined,
        pendingRecipients: ['staff@test.com'],
        permanentRecipientKeys: [],
      })
    })

    it('mapeia campos opcionais preenchidos (sendingAt, nextAttemptAt, failedAt, expiresAt, lastErrorCode, permanentRecipientKeys)', async () => {
      const occurredAt = new Date('2026-12-30T10:00:00.000Z')
      const sendingAt = new Date('2026-12-30T10:01:00.000Z')
      const nextAttemptAt = new Date('2026-12-30T10:05:00.000Z')
      const failedAt = new Date('2026-12-30T10:10:00.000Z')
      const expiresAt = new Date('2026-12-30T11:00:00.000Z')

      findManyMock.mockResolvedValueOnce([
        {
          id: 2,
          publicId: 'public-id-full',
          type: 'PasswordResetRequested',
          status: 'FAILED',
          payload: { a: 1 },
          attempts: 5,
          dispatchVersion: 3,
          occurredAt,
          sendingAt,
          nextAttemptAt,
          failedAt,
          expiresAt,
          lastErrorCode: 'PROVIDER_PERMANENT',
          pendingRecipients: ['user'],
          permanentRecipientKeys: ['user', 'staff'],
        },
      ])

      const result = await repository.findPending(5)

      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value[0]).toEqual({
        id: 2,
        publicId: 'public-id-full',
        type: 'PasswordResetRequested',
        status: IOutboxEventStatus.FAILED,
        payload: { a: 1 },
        attempts: 5,
        dispatchVersion: 3,
        occurredAt,
        sendingAt,
        nextAttemptAt,
        failedAt,
        expiresAt,
        lastErrorCode: 'PROVIDER_PERMANENT',
        pendingRecipients: ['user'],
        permanentRecipientKeys: ['user', 'staff'],
      })
    })

    it('findPending mapeia falhas de banco para err via infraErrorMapper', async () => {
      findManyMock.mockRejectedValueOnce(new Error('db fail'))

      const result = await repository.findPending(10)

      expect(isErr(result)).toBe(true)
      expect(map).toHaveBeenCalledOnce()
    })
  })

  describe('create (expiresAt)', () => {
    it('persiste expiresAt para eventos expiráveis', async () => {
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000)
      const payload = {
        userPublicId: 'user-1',
        name: 'João',
        email: 'joao@test.com',
        token: 'token-cru',
        tokenExpiresAt: expiresAt.toISOString(),
      }
      createMock.mockResolvedValueOnce({
        id: 1,
        publicId: 'public-id',
        type: 'PasswordResetRequested',
        status: 'PENDING',
        payload,
        attempts: 0,
        occurredAt: new Date(),
        sendingAt: null,
        expiresAt,
      })

      const result = await repository.create({
        status: IOutboxEventStatus.PENDING,
        type: 'PasswordResetRequested',
        payload,
        expiresAt,
      })

      expect(createMock).toHaveBeenCalledWith({
        data: {
          type: 'PasswordResetRequested',
          status: IOutboxEventStatus.PENDING,
          payload,
          expiresAt,
        },
      })
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value.expiresAt).toEqual(expiresAt)
    })

    it('persiste expiresAt null para eventos de formulário', async () => {
      createMock.mockResolvedValueOnce({
        id: 1,
        publicId: 'public-id',
        type: 'FormSubmissionCreated',
        status: 'PENDING',
        payload: {},
        attempts: 0,
        occurredAt: new Date(),
        sendingAt: null,
        expiresAt: null,
      })

      await repository.create({
        status: IOutboxEventStatus.PENDING,
        type: 'FormSubmissionCreated',
        payload: {},
      })

      expect(createMock).toHaveBeenCalledWith({
        data: {
          type: 'FormSubmissionCreated',
          status: IOutboxEventStatus.PENDING,
          payload: {},
          expiresAt: null,
        },
      })
    })

    it('mapeia falhas de banco no create via domainErrorMapper', async () => {
      createMock.mockRejectedValueOnce(makePrismaError('P2002'))

      const result = await repository.create({
        status: IOutboxEventStatus.PENDING,
        type: 'FormSubmissionCreated',
        payload: {},
      })

      expect(isErr(result)).toBe(true)
      expect(domainMap).toHaveBeenCalledOnce()
      expect(map).not.toHaveBeenCalled()
    })
  })

  describe('deleteExpired', () => {
    it('busca um lote de ids por expiresAt <= agora e deleta por id, retornando a contagem', async () => {
      const now = new Date()
      findManyMock.mockResolvedValueOnce([{ id: 1 }, { id: 2 }])
      deleteManyMock.mockResolvedValueOnce({ count: 2 })

      const result = await repository.deleteExpired(now, 50)

      expect(findManyMock).toHaveBeenCalledWith({
        where: { expiresAt: { lte: now } },
        select: { id: true },
        orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
        take: 50,
      })
      expect(deleteManyMock).toHaveBeenCalledWith({ where: { id: { in: [1, 2] }, expiresAt: { lte: now } } })
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toBe(2)
    })

    it('lote vazio retorna 0 sem chamar deleteMany', async () => {
      findManyMock.mockResolvedValueOnce([])

      const result = await repository.deleteExpired(new Date(), 50)

      expect(deleteManyMock).not.toHaveBeenCalled()
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toBe(0)
    })

    it('erro do banco vira err via mapper', async () => {
      findManyMock.mockRejectedValueOnce(makePrismaError('P2002'))

      const result = await repository.deleteExpired(new Date(), 50)

      expect(isErr(result)).toBe(true)
      expect(map).toHaveBeenCalledOnce()
    })
  })

  describe('deleteOlderThan', () => {
    it('busca um lote de ids por occurredAt < corte e deleta por id, acumulando byStatus', async () => {
      const cutoff = new Date()
      findManyMock.mockResolvedValueOnce([
        { id: 1, status: 'PENDING' },
        { id: 2, status: 'FAILED' },
        { id: 3, status: 'FAILED' },
      ])
      deleteManyMock.mockResolvedValueOnce({ count: 3 })

      const result = await repository.deleteOlderThan(cutoff, 50)

      expect(findManyMock).toHaveBeenCalledWith({
        where: { occurredAt: { lt: cutoff } },
        select: { id: true, status: true },
        orderBy: { occurredAt: 'asc' },
        take: 50,
      })
      expect(deleteManyMock).toHaveBeenCalledWith({ where: { id: { in: [1, 2, 3] } } })
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toEqual({
        deleted: 3,
        byStatus: { [IOutboxEventStatus.PENDING]: 1, [IOutboxEventStatus.FAILED]: 2 },
      })
    })

    it('lote vazio retorna 0 sem chamar deleteMany', async () => {
      findManyMock.mockResolvedValueOnce([])

      const result = await repository.deleteOlderThan(new Date(), 50)

      expect(deleteManyMock).not.toHaveBeenCalled()
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toEqual({ deleted: 0, byStatus: {} })
    })

    it('erro do banco vira err via mapper', async () => {
      findManyMock.mockRejectedValueOnce(new Error('rede caiu'))

      const result = await repository.deleteOlderThan(new Date(), 50)

      expect(isErr(result)).toBe(true)
      expect(map).toHaveBeenCalledOnce()
    })
  })

  describe('deleteFailedOlderThan', () => {
    it('busca um lote de ids com status FAILED e failedAt <= corte, re-aplica predicado no delete e retorna a contagem', async () => {
      const cutoff = new Date()
      findManyMock.mockResolvedValueOnce([{ id: 1 }, { id: 2 }])
      deleteManyMock.mockResolvedValueOnce({ count: 2 })

      const result = await repository.deleteFailedOlderThan(cutoff, 50)

      expect(findManyMock).toHaveBeenCalledWith({
        where: {
          status: IOutboxEventStatus.FAILED,
          failedAt: { lte: cutoff },
        },
        select: { id: true },
        orderBy: [{ failedAt: 'asc' }, { id: 'asc' }],
        take: 50,
      })
      expect(deleteManyMock).toHaveBeenCalledWith({
        where: { id: { in: [1, 2] }, status: IOutboxEventStatus.FAILED, failedAt: { lte: cutoff } },
      })
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toBe(2)
    })

    it('lote vazio retorna 0 sem chamar deleteMany', async () => {
      findManyMock.mockResolvedValueOnce([])

      const result = await repository.deleteFailedOlderThan(new Date(), 50)

      expect(deleteManyMock).not.toHaveBeenCalled()
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toBe(0)
    })

    it('erro do banco vira err via mapper', async () => {
      findManyMock.mockRejectedValueOnce(new Error('banco inacessível'))

      const result = await repository.deleteFailedOlderThan(new Date(), 50)

      expect(isErr(result)).toBe(true)
      expect(map).toHaveBeenCalledOnce()
    })
  })

  describe('claim (Compare-And-Set otimista)', () => {
    it('reivindica evento PENDING com sucesso quando count é 1', async () => {
      updateManyMock.mockResolvedValueOnce({ count: 1 })

      const result = await repository.claim({
        publicId: 'ev-1',
        fromStatus: IOutboxEventStatus.PENDING,
      })

      expect(updateManyMock).toHaveBeenCalledWith({
        where: {
          publicId: 'ev-1',
          status: IOutboxEventStatus.PENDING,
        },
        data: {
          status: IOutboxEventStatus.SENDING,
          sendingAt: expect.any(Date),
          nextAttemptAt: null,
          attempts: { increment: 1 },
          dispatchVersion: { increment: 1 },
        },
      })
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toBe(true)
    })

    it('retorna false quando count é 0 (disputa de concorrência / já reivindicado)', async () => {
      updateManyMock.mockResolvedValueOnce({ count: 0 })

      const result = await repository.claim({
        publicId: 'ev-1',
        fromStatus: IOutboxEventStatus.PENDING,
      })

      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toBe(false)
    })

    it('reivindica evento SENDING travado respeitando sendingAt <= stuckBefore', async () => {
      const stuckBefore = new Date(Date.now() - 15 * 60 * 1000)
      updateManyMock.mockResolvedValueOnce({ count: 1 })

      const result = await repository.claim({
        publicId: 'ev-stuck',
        fromStatus: IOutboxEventStatus.SENDING,
        stuckBefore,
      })

      expect(updateManyMock).toHaveBeenCalledWith({
        where: {
          publicId: 'ev-stuck',
          status: IOutboxEventStatus.SENDING,
          sendingAt: { lte: stuckBefore },
        },
        data: {
          status: IOutboxEventStatus.SENDING,
          sendingAt: expect.any(Date),
          nextAttemptAt: null,
          attempts: { increment: 1 },
          dispatchVersion: { increment: 1 },
        },
      })
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toBe(true)
    })

    it('mapeia falhas de banco para err via infraErrorMapper', async () => {
      updateManyMock.mockRejectedValueOnce(new Error('conexão perdida'))

      const result = await repository.claim({
        publicId: 'ev-1',
        fromStatus: IOutboxEventStatus.PENDING,
      })

      expect(isErr(result)).toBe(true)
      expect(map).toHaveBeenCalledOnce()
    })

    it('reivindica PENDING com expectedVersion, maxAttempts e now incluindo cláusulas de expiração e due', async () => {
      const now = new Date('2026-12-30T12:00:00.000Z')
      updateManyMock.mockResolvedValueOnce({ count: 1 })

      const result = await repository.claim({
        publicId: 'ev-pending',
        fromStatus: IOutboxEventStatus.PENDING,
        expectedVersion: 2,
        maxAttempts: 5,
        now,
      })

      expect(updateManyMock).toHaveBeenCalledWith({
        where: {
          publicId: 'ev-pending',
          status: IOutboxEventStatus.PENDING,
          dispatchVersion: 2,
          attempts: { lt: 5 },
          AND: [
            { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
            { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
          ],
        },
        data: {
          status: IOutboxEventStatus.SENDING,
          sendingAt: now,
          nextAttemptAt: null,
          attempts: { increment: 1 },
          dispatchVersion: { increment: 1 },
        },
      })
      expect(isOk(result) && result.value).toBe(true)
    })

    it('reivindica PENDING com allowFutureAttempt=true omitindo cláusula nextAttemptAt mas mantendo expiração', async () => {
      const now = new Date('2026-12-30T12:00:00.000Z')
      updateManyMock.mockResolvedValueOnce({ count: 1 })

      const result = await repository.claim({
        publicId: 'ev-future',
        fromStatus: IOutboxEventStatus.PENDING,
        now,
        allowFutureAttempt: true,
      })

      expect(updateManyMock).toHaveBeenCalledWith({
        where: {
          publicId: 'ev-future',
          status: IOutboxEventStatus.PENDING,
          AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
        },
        data: {
          status: IOutboxEventStatus.SENDING,
          sendingAt: now,
          nextAttemptAt: null,
          attempts: { increment: 1 },
          dispatchVersion: { increment: 1 },
        },
      })
      expect(isOk(result) && result.value).toBe(true)
    })

    it('reivindica SENDING com now e stuckBefore omitindo cláusula nextAttemptAt mas mantendo expiração', async () => {
      const now = new Date('2026-12-30T12:00:00.000Z')
      const stuckBefore = new Date('2026-12-30T11:55:00.000Z')
      updateManyMock.mockResolvedValueOnce({ count: 1 })

      const result = await repository.claim({
        publicId: 'ev-sending-now',
        fromStatus: IOutboxEventStatus.SENDING,
        stuckBefore,
        now,
      })

      expect(updateManyMock).toHaveBeenCalledWith({
        where: {
          publicId: 'ev-sending-now',
          status: IOutboxEventStatus.SENDING,
          sendingAt: { lte: stuckBefore },
          AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
        },
        data: {
          status: IOutboxEventStatus.SENDING,
          sendingAt: now,
          nextAttemptAt: null,
          attempts: { increment: 1 },
          dispatchVersion: { increment: 1 },
        },
      })
      expect(isOk(result) && result.value).toBe(true)
    })
  })

  describe('findFailed', () => {
    it('busca eventos com status FAILED ordenados por occurredAt desc respeitando take', async () => {
      findManyMock.mockResolvedValueOnce([
        {
          id: 1,
          publicId: 'ev-failed-1',
          type: 'FormSubmissionCreated',
          status: IOutboxEventStatus.FAILED,
          payload: {},
          attempts: 5,
          occurredAt: new Date(),
          sendingAt: null,
          expiresAt: null,
          pendingRecipients: [],
        },
      ])

      const result = await repository.findFailed(10)

      expect(findManyMock).toHaveBeenCalledWith({
        where: { status: IOutboxEventStatus.FAILED },
        orderBy: { occurredAt: 'desc' },
        take: 10,
      })
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toHaveLength(1)
      expect(result.value[0].status).toBe(IOutboxEventStatus.FAILED)
    })

    it('mapeia falhas de banco para err via infraErrorMapper', async () => {
      findManyMock.mockRejectedValueOnce(new Error('banco indisponível'))

      const result = await repository.findFailed(10)

      expect(isErr(result)).toBe(true)
      expect(map).toHaveBeenCalledOnce()
    })
  })

  describe('retryFailed', () => {
    it('atualiza evento de FAILED para PENDING com attempts 0 e sendingAt null', async () => {
      updateManyMock.mockResolvedValueOnce({ count: 1 })

      const result = await repository.retryFailed('ev-retry')

      expect(updateManyMock).toHaveBeenCalledWith({
        where: {
          publicId: 'ev-retry',
          status: IOutboxEventStatus.FAILED,
        },
        data: {
          status: IOutboxEventStatus.PENDING,
          sendingAt: null,
          nextAttemptAt: null,
          failedAt: null,
          lastErrorCode: null,
          attempts: 0,
          dispatchVersion: { increment: 1 },
        },
      })
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toBe(true)
    })

    it('retorna false quando count === 0 (evento inexistente ou não FAILED)', async () => {
      updateManyMock.mockResolvedValueOnce({ count: 0 })

      const result = await repository.retryFailed('ev-nao-failed')

      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toBe(false)
    })

    it('mapeia falhas de banco para err via infraErrorMapper', async () => {
      updateManyMock.mockRejectedValueOnce(new Error('erro no banco'))

      const result = await repository.retryFailed('ev-retry')

      expect(isErr(result)).toBe(true)
      expect(map).toHaveBeenCalledOnce()
    })
  })

  describe('operações versionadas, cursores e métricas de backlog', () => {
    const rawRow = {
      id: 10,
      publicId: 'ev-v1',
      type: 'FormSubmissionCreated',
      status: IOutboxEventStatus.PENDING,
      payload: { email: 'a@b.com' },
      attempts: 1,
      dispatchVersion: 2,
      occurredAt: new Date('2026-12-30T10:00:00.000Z'),
      sendingAt: null,
      nextAttemptAt: null,
      failedAt: null,
      expiresAt: null,
      lastErrorCode: null,
      pendingRecipients: ['user'],
      permanentRecipientKeys: [],
    }

    it('findByPublicId passa where exato e retorna entidade, null ou err', async () => {
      findUniqueMock.mockResolvedValueOnce(rawRow).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('db'))
      const found = await repository.findByPublicId('ev-v1')
      expect(findUniqueMock).toHaveBeenNthCalledWith(1, { where: { publicId: 'ev-v1' } })
      expect(isOk(found) && found.value?.publicId).toBe('ev-v1')
      expect(isOk(found) && found.value?.dispatchVersion).toBe(2)

      const missing = await repository.findByPublicId('ev-none')
      expect(findUniqueMock).toHaveBeenNthCalledWith(2, { where: { publicId: 'ev-none' } })
      expect(isOk(missing) && missing.value).toBeNull()

      expect(isErr(await repository.findByPublicId('ev-err'))).toBe(true)
    })

    it('findPendingDue aplica filtros completos e mínimos com where/orderBy/take exatos e mapeia entidades', async () => {
      const now = new Date('2026-12-30T12:00:00.000Z')
      const occurredBefore = new Date('2026-12-30T11:59:00.000Z')
      findManyMock.mockResolvedValueOnce([rawRow]).mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('db'))

      const full = await repository.findPendingDue({
        now,
        occurredBefore,
        limit: 10,
        afterId: 5,
        onlyExpiring: true,
      })
      expect(findManyMock).toHaveBeenNthCalledWith(1, {
        where: {
          status: IOutboxEventStatus.PENDING,
          id: { gt: 5 },
          occurredAt: { lte: occurredBefore },
          expiresAt: { not: null },
          AND: [
            { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
            { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
          ],
        },
        orderBy: [{ id: 'asc' }],
        take: 10,
      })
      expect(isOk(full)).toBe(true)
      if (isOk(full)) {
        expect(full.value).toHaveLength(1)
        expect(full.value[0].publicId).toBe('ev-v1')
        expect(full.value[0].dispatchVersion).toBe(2)
      }

      const minimal = await repository.findPendingDue({ now, limit: 25 })
      expect(findManyMock).toHaveBeenNthCalledWith(2, {
        where: {
          status: IOutboxEventStatus.PENDING,
          AND: [
            { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
            { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
          ],
        },
        orderBy: [{ id: 'asc' }],
        take: 25,
      })
      expect(isOk(minimal) && minimal.value).toEqual([])

      expect(isErr(await repository.findPendingDue({ now, limit: 10 }))).toBe(true)
    })

    it('findStuckCursor aplica filtros completos e mínimos com where/orderBy/take exatos e mapeia entidades', async () => {
      const stuckBefore = new Date('2026-12-30T12:00:00.000Z')
      findManyMock.mockResolvedValueOnce([rawRow]).mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('db'))

      const full = await repository.findStuckCursor({ stuckBefore, limit: 10, afterId: 5, onlyExpiring: true })
      expect(findManyMock).toHaveBeenNthCalledWith(1, {
        where: {
          status: IOutboxEventStatus.SENDING,
          sendingAt: { lte: stuckBefore },
          id: { gt: 5 },
          expiresAt: { not: null },
        },
        orderBy: [{ id: 'asc' }],
        take: 10,
      })
      expect(isOk(full)).toBe(true)
      if (isOk(full)) {
        expect(full.value).toHaveLength(1)
        expect(full.value[0].publicId).toBe('ev-v1')
      }

      const minimal = await repository.findStuckCursor({ stuckBefore, limit: 15 })
      expect(findManyMock).toHaveBeenNthCalledWith(2, {
        where: {
          status: IOutboxEventStatus.SENDING,
          sendingAt: { lte: stuckBefore },
        },
        orderBy: [{ id: 'asc' }],
        take: 15,
      })
      expect(isOk(minimal) && minimal.value).toEqual([])

      expect(isErr(await repository.findStuckCursor({ stuckBefore, limit: 10 }))).toBe(true)
    })

    it('revertSendingToPending envia where/data exatos com e sem opcionais e trata count 0/1/erro', async () => {
      const now = new Date('2026-12-30T12:00:00.000Z')
      updateManyMock
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 })
        .mockRejectedValueOnce(new Error('db'))

      const revFull = await repository.revertSendingToPending({
        publicId: 'ev-v1',
        expectedVersion: 1,
        nextAttemptAt: now,
        lastErrorCode: 'TRANSIENT_RETRY',
        decrementAttempt: true,
        pendingRecipients: ['user'],
        permanentRecipientKeys: ['staff'],
      })
      expect(updateManyMock).toHaveBeenNthCalledWith(1, {
        where: {
          publicId: 'ev-v1',
          status: IOutboxEventStatus.SENDING,
          dispatchVersion: 1,
        },
        data: {
          status: IOutboxEventStatus.PENDING,
          sendingAt: null,
          nextAttemptAt: now,
          lastErrorCode: 'TRANSIENT_RETRY',
          attempts: { decrement: 1 },
          pendingRecipients: ['user'],
          permanentRecipientKeys: ['staff'],
        },
      })
      expect(isOk(revFull) && revFull.value).toBe(true)

      const revMin = await repository.revertSendingToPending({
        publicId: 'ev-v1',
        expectedVersion: 2,
        nextAttemptAt: null,
      })
      expect(updateManyMock).toHaveBeenNthCalledWith(2, {
        where: {
          publicId: 'ev-v1',
          status: IOutboxEventStatus.SENDING,
          dispatchVersion: 2,
        },
        data: {
          status: IOutboxEventStatus.PENDING,
          sendingAt: null,
          nextAttemptAt: null,
        },
      })
      expect(isOk(revMin) && revMin.value).toBe(false)

      expect(
        isErr(await repository.revertSendingToPending({ publicId: 'ev-v1', expectedVersion: 1, nextAttemptAt: null })),
      ).toBe(true)
    })

    it('markTerminalFailed envia where/data exatos com e sem opcionais e trata count 0/1/erro', async () => {
      const explicitFailedAt = new Date('2026-12-30T12:05:00.000Z')
      updateManyMock
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 })
        .mockRejectedValueOnce(new Error('db'))

      const failedFull = await repository.markTerminalFailed({
        publicId: 'ev-v1',
        expectedVersion: 1,
        fromStatus: IOutboxEventStatus.SENDING,
        lastErrorCode: 'PROVIDER_PERMANENT',
        failedAt: explicitFailedAt,
        pendingRecipients: [],
        permanentRecipientKeys: ['user'],
      })
      expect(updateManyMock).toHaveBeenNthCalledWith(1, {
        where: {
          publicId: 'ev-v1',
          dispatchVersion: 1,
          status: IOutboxEventStatus.SENDING,
        },
        data: {
          status: IOutboxEventStatus.FAILED,
          sendingAt: null,
          nextAttemptAt: null,
          failedAt: explicitFailedAt,
          lastErrorCode: 'PROVIDER_PERMANENT',
          pendingRecipients: [],
          permanentRecipientKeys: ['user'],
        },
      })
      expect(isOk(failedFull) && failedFull.value).toBe(true)

      const failedMin = await repository.markTerminalFailed({
        publicId: 'ev-v2',
        lastErrorCode: 'TRANSIENT_EXHAUSTED',
      })
      expect(updateManyMock).toHaveBeenNthCalledWith(2, {
        where: { publicId: 'ev-v2' },
        data: {
          status: IOutboxEventStatus.FAILED,
          sendingAt: null,
          nextAttemptAt: null,
          failedAt: expect.any(Date),
          lastErrorCode: 'TRANSIENT_EXHAUSTED',
        },
      })
      expect(isOk(failedMin) && failedMin.value).toBe(false)

      expect(isErr(await repository.markTerminalFailed({ publicId: 'ev-v1', lastErrorCode: 'X' }))).toBe(true)
    })

    it('deleteByVersion envia where exato e retorna true/false/err conforme count', async () => {
      deleteManyMock
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 })
        .mockRejectedValueOnce(new Error('db'))

      const deleted = await repository.deleteByVersion('ev-v1', 2)
      expect(deleteManyMock).toHaveBeenNthCalledWith(1, {
        where: { publicId: 'ev-v1', status: IOutboxEventStatus.SENDING, dispatchVersion: 2 },
      })
      expect(isOk(deleted) && deleted.value).toBe(true)

      const missed = await repository.deleteByVersion('ev-v1', 99)
      expect(isOk(missed) && missed.value).toBe(false)

      expect(isErr(await repository.deleteByVersion('ev-v1', 2))).toBe(true)
    })

    it('updateRecipientProgress envia where/data exatos com e sem permanentRecipientKeys e trata count 0/1/erro', async () => {
      updateManyMock
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 })
        .mockRejectedValueOnce(new Error('db'))

      const progFull = await repository.updateRecipientProgress({
        publicId: 'ev-v1',
        expectedVersion: 2,
        pendingRecipients: ['user'],
        permanentRecipientKeys: ['staff'],
      })
      expect(updateManyMock).toHaveBeenNthCalledWith(1, {
        where: {
          publicId: 'ev-v1',
          status: IOutboxEventStatus.SENDING,
          dispatchVersion: 2,
        },
        data: {
          pendingRecipients: ['user'],
          permanentRecipientKeys: ['staff'],
        },
      })
      expect(isOk(progFull) && progFull.value).toBe(true)

      const progMin = await repository.updateRecipientProgress({
        publicId: 'ev-v1',
        expectedVersion: 3,
        pendingRecipients: [],
      })
      expect(updateManyMock).toHaveBeenNthCalledWith(2, {
        where: {
          publicId: 'ev-v1',
          status: IOutboxEventStatus.SENDING,
          dispatchVersion: 3,
        },
        data: {
          pendingRecipients: [],
        },
      })
      expect(isOk(progMin) && progMin.value).toBe(false)

      expect(
        isErr(
          await repository.updateRecipientProgress({ publicId: 'ev-v1', expectedVersion: 2, pendingRecipients: [] }),
        ),
      ).toBe(true)
    })

    it('countValidOlderThan envia filtros exatos para PENDING e SENDING e trata erro', async () => {
      const cutoff = new Date('2026-12-30T12:00:00.000Z')
      countMock.mockResolvedValueOnce(3).mockResolvedValueOnce(2)

      const aged = await repository.countValidOlderThan(cutoff)

      expect(countMock).toHaveBeenNthCalledWith(1, {
        where: { status: IOutboxEventStatus.PENDING, occurredAt: { lt: cutoff } },
      })
      expect(countMock).toHaveBeenNthCalledWith(2, {
        where: { status: IOutboxEventStatus.SENDING, occurredAt: { lt: cutoff } },
      })
      expect(isOk(aged) && aged.value).toEqual({ pending: 3, sending: 2 })

      countMock.mockRejectedValueOnce(new Error('db'))
      expect(isErr(await repository.countValidOlderThan(cutoff))).toBe(true)
    })

    it('getBacklogMetrics envia queries exatas, resolve oldestDueAt com/sem nextAttemptAt e trata linhas nulas/erro', async () => {
      const now = new Date('2026-12-30T12:00:00.000Z')
      const stuckThresholdMs = 300_000
      const expectedStuckBefore = new Date(now.getTime() - stuckThresholdMs)
      const pendingAt = new Date('2026-12-30T11:50:00.000Z')
      const dueOccurredAt = new Date('2026-12-30T11:52:00.000Z')
      const dueNextAttemptAt = new Date('2026-12-30T11:55:00.000Z')

      findFirstMock
        .mockResolvedValueOnce({ occurredAt: pendingAt })
        .mockResolvedValueOnce({ occurredAt: dueOccurredAt, nextAttemptAt: dueNextAttemptAt })
      countMock.mockResolvedValueOnce(4)

      const metrics = await repository.getBacklogMetrics(now, stuckThresholdMs)

      expect(findFirstMock).toHaveBeenNthCalledWith(1, {
        where: {
          status: IOutboxEventStatus.PENDING,
          AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
        },
        orderBy: { occurredAt: 'asc' },
        select: { occurredAt: true },
      })
      expect(findFirstMock).toHaveBeenNthCalledWith(2, {
        where: {
          status: IOutboxEventStatus.PENDING,
          AND: [
            { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
            { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
          ],
        },
        orderBy: [{ nextAttemptAt: 'asc' }, { occurredAt: 'asc' }],
        select: { occurredAt: true, nextAttemptAt: true },
      })
      expect(countMock).toHaveBeenCalledWith({
        where: {
          status: IOutboxEventStatus.SENDING,
          sendingAt: { lte: expectedStuckBefore },
          AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
        },
      })
      expect(isOk(metrics) && metrics.value).toEqual({
        oldestPendingOccurredAt: pendingAt,
        oldestDueAt: dueNextAttemptAt,
        stuckSendingCount: 4,
      })

      // nextAttemptAt null -> falls back to occurredAt
      findFirstMock
        .mockResolvedValueOnce({ occurredAt: pendingAt })
        .mockResolvedValueOnce({ occurredAt: dueOccurredAt, nextAttemptAt: null })
      countMock.mockResolvedValueOnce(1)
      const metricsNoNext = await repository.getBacklogMetrics(now, stuckThresholdMs)
      expect(isOk(metricsNoNext) && metricsNoNext.value).toEqual({
        oldestPendingOccurredAt: pendingAt,
        oldestDueAt: dueOccurredAt,
        stuckSendingCount: 1,
      })

      // Both null -> returns nulls
      findFirstMock.mockResolvedValueOnce(null).mockResolvedValueOnce(null)
      countMock.mockResolvedValueOnce(0)
      const emptyMetrics = await repository.getBacklogMetrics(now, stuckThresholdMs)
      expect(isOk(emptyMetrics) && emptyMetrics.value).toEqual({
        oldestPendingOccurredAt: null,
        oldestDueAt: null,
        stuckSendingCount: 0,
      })

      findFirstMock.mockRejectedValueOnce(new Error('db'))
      expect(isErr(await repository.getBacklogMetrics(now, stuckThresholdMs))).toBe(true)
    })
  })
})
