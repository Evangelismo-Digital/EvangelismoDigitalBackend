import { describe, it, expect, vi, beforeEach } from 'vitest'
import { OutboxEventUseCase } from './outbox-event.service'
import { IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { InMemoryOutboxRepository } from '@infra/outbox/repositories/in-memory-outbox.repository'
import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'
import { ok, err, isErr } from '@common/utils/result'
import { OutboxOperationFailedInfraError } from '@infra/outbox/errors/outbox-errors'
import { Prisma } from '@prisma/client'
import { anOutboxEvent } from '../../../testing/an-outbox-event'

const persisted = anOutboxEvent()

describe('OutboxEventUseCase', () => {
  let repository: InMemoryOutboxRepository
  let useCase: OutboxEventUseCase

  beforeEach(() => {
    repository = new InMemoryOutboxRepository()
    vi.spyOn(repository, 'create')
    useCase = new OutboxEventUseCase(repository)
  })

  it('persists the event with PENDING status and the caller payload', async () => {
    vi.mocked(repository.create).mockResolvedValue(ok(persisted))

    const input = {
      type: OUTBOX_EVENT_TYPES.FORM_VISITOR_EMAIL_REQUESTED,
      payload: { name: 'Ana', email: 'ana@example.com', decisaoPorCristo: false },
    } as const

    await useCase.register(input)

    expect(repository.create).toHaveBeenCalledWith({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_VISITOR_EMAIL_REQUESTED,
      payload: { name: 'Ana', email: 'ana@example.com', decisaoPorCristo: false },
    })
  })

  it('forwards expiresAt for expirable event types', async () => {
    vi.mocked(repository.create).mockResolvedValue(ok(persisted))
    const expiresAt = new Date('2026-02-01T00:00:00Z')

    await useCase.register({
      type: OUTBOX_EVENT_TYPES.PASSWORD_RESET_REQUESTED,
      payload: {
        userPublicId: 'u-1',
        name: 'Ana',
        email: 'ana@example.com',
        token: 'raw-token',
        tokenExpiresAt: expiresAt.toISOString(),
      },
      expiresAt,
    })

    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({ status: IOutboxEventStatus.PENDING, expiresAt }),
    )
  })

  it('returns the repository success Result verbatim', async () => {
    const success = ok(persisted)
    vi.mocked(repository.create).mockResolvedValue(success)

    const result = await useCase.register({
      type: OUTBOX_EVENT_TYPES.FORM_VISITOR_EMAIL_REQUESTED,
      payload: {},
    } as never)

    expect(result).toBe(success)
  })

  it('propagates a repository failure Result without wrapping it', async () => {
    const failure = err(
      new OutboxOperationFailedInfraError(
        new Prisma.PrismaClientKnownRequestError('fk', { code: 'P2003', clientVersion: '7' }),
      ),
    )
    vi.mocked(repository.create).mockResolvedValue(failure)

    const result = await useCase.register({
      type: OUTBOX_EVENT_TYPES.FORM_VISITOR_EMAIL_REQUESTED,
      payload: {},
    } as never)

    expect(isErr(result)).toBe(true)
    expect(result).toBe(failure)
  })
})
