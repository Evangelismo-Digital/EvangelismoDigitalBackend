import { vi, describe, it, expect, beforeEach } from 'vitest'

vi.mock('@config/env/index', () => ({
  env: {
    NODE_ENV: 'test',
    LOG_LEVEL: 'info',
    DATABASE_URL: 'http://localhost',
    REDIS_HOST: 'localhost',
    REDIS_PORT: 6379,
    APP_NAME: 'Test',
    APP_PORT: 3000,
    JWT_SECRET: 'x'.repeat(60),
    FRONTEND_URL: 'http://localhost:5173',
    HASH_SALT_ROUNDS: 12,
    SMTP_EMAIL: 'test@example.com',
    SMTP_PASSWORD: 'test',
    SMTP_PORT: 465,
    SMTP_HOST: 'smtp.test.com',
    SMTP_SECURE: true,
    EMAIL_ASSETS_BASE_URL: 'https://evangelismo-digital-sage.vercel.app',
    ADMIN_EMAIL: 'admin@example.com',
    SENTRY_DSN: '',
  },
}))

vi.mock('@infra/logger', () => {
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(),
  }
  logger.child.mockReturnValue(logger)
  return { logger }
})

const mockAcquire = vi.fn()
const mockRenew = vi.fn()
const mockRelease = vi.fn()

vi.mock('@infra/distributed-lock/distributed-lock', () => ({
  DistributedLock: {
    acquire: (...args: unknown[]) => mockAcquire(...args),
    renew: (...args: unknown[]) => mockRenew(...args),
    release: (...args: unknown[]) => mockRelease(...args),
  },
}))

const mockQueueAdd = vi.fn()

vi.mock('@infra/mail/queue/mail-queue', () => ({
  getMailQueue: () => ({ add: mockQueueAdd }),
}))

const mockCaptureError = vi.fn()

vi.mock('@infra/sentry/capture', () => ({
  captureError: (...args: unknown[]) => mockCaptureError(...args),
}))

const mockDispatchedInc = vi.fn()
const mockClaimedInc = vi.fn()
const mockRevertedInc = vi.fn()
const mockRevertFailedInc = vi.fn()
const mockTerminalFailInc = vi.fn()
const mockExpiredInc = vi.fn()
const mockStuckRecoveredInc = vi.fn()

vi.mock('@infra/metrics/outbox-metrics', () => ({
  collectMetricsOutboxEventsDispatched: { inc: (...args: unknown[]) => mockDispatchedInc(...args) },
  collectMetricsOutboxEventsClaimed: { inc: (...args: unknown[]) => mockClaimedInc(...args) },
  collectMetricsOutboxEventsReverted: { inc: (...args: unknown[]) => mockRevertedInc(...args) },
  collectMetricsOutboxEventsRevertFailed: { inc: (...args: unknown[]) => mockRevertFailedInc(...args) },
  collectMetricsOutboxEventsMarkedAsTerminalFail: { inc: (...args: unknown[]) => mockTerminalFailInc(...args) },
  collectMetricsOutboxEventsExpired: { inc: (...args: unknown[]) => mockExpiredInc(...args) },
  collectMetricsOutboxEventsStuckSendingEventsRecovered: {
    inc: (...args: unknown[]) => mockStuckRecoveredInc(...args),
  },
}))

import { OutboxProcessor } from './outbox-processor'
import { makeOutboxDispatchStrategyRegistry } from './make-outbox-dispatch-registry'
import { InMemoryOutboxRepository } from '@infra/outbox/repositories/in-memory-outbox.repository'
import { IOutboxEvent, IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { isOk, ok, err } from '@common/utils/result'
import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { PASSWORD_RESET_CONSTANTS } from '@common/messages/constants/auth/password-reset'
import { ContactEmailStrategy } from '@modules/forms/strategies/contact-email.strategy'
import { DecisionForChristEmailStrategy } from '@modules/forms/strategies/decision-for-christ-email.strategy'
import { InfrastructureError } from '@common/errors/infrastructure-error'
import { logger } from '@infra/logger'
import { OUTBOX_LOGS } from '@common/messages/constants/logs/outbox'
import { OUTBOX_ERROR_CODES } from '@infra/outbox/policies/outbox-retry-policy'

class StrategyTestError extends InfrastructureError {
  constructor() {
    super({ code: 'STRATEGY_TEST_ERROR', message: 'falha de estratégia injetada' })
  }
}

async function createEvent(
  repository: InMemoryOutboxRepository,
  overrides?: { decisaoPorCristo?: boolean; attempts?: number },
): Promise<IOutboxEvent> {
  const created = await repository.create({
    status: IOutboxEventStatus.PENDING,
    type: 'FormSubmissionCreated',
    payload: {
      name: 'João',
      lastName: 'Silva',
      email: 'joao@test.com',
      decisaoPorCristo: overrides?.decisaoPorCristo ?? false,
    },
  })
  if (!isOk(created)) throw new Error('setup: falha ao criar evento')

  if (overrides?.attempts !== undefined) {
    const item = repository.items.find((e) => e.publicId === created.value.publicId)!
    item.attempts = overrides.attempts
  }

  return repository.items.find((e) => e.publicId === created.value.publicId)!
}

async function createPasswordResetEvent(repository: InMemoryOutboxRepository, expiresAt: Date): Promise<IOutboxEvent> {
  const created = await repository.create({
    status: IOutboxEventStatus.PENDING,
    type: 'PasswordResetRequested',
    payload: {
      userPublicId: 'user-1',
      name: 'João',
      email: 'joao@test.com',
      token: 'token-cru-abc123',
      tokenExpiresAt: expiresAt.toISOString(),
    },
    expiresAt,
  })
  if (!isOk(created)) throw new Error('setup: falha ao criar evento de reset')

  return repository.items.find((e) => e.publicId === created.value.publicId)!
}

describe('OutboxProcessor', () => {
  let repository: InMemoryOutboxRepository
  let processor: OutboxProcessor

  beforeEach(() => {
    vi.clearAllMocks()
    repository = new InMemoryOutboxRepository()
    processor = new OutboxProcessor(repository, makeOutboxDispatchStrategyRegistry())

    mockAcquire.mockResolvedValue('lock-token')
    mockRenew.mockResolvedValue(true)
    mockRelease.mockResolvedValue(true)
    mockQueueAdd.mockResolvedValue({})
  })

  describe('processByPublicId', () => {
    it('lança erro quando findByPublicId falha', async () => {
      repository.shouldFailOn.findByPublicId = true

      await expect(processor.processByPublicId('any-id')).rejects.toBeInstanceOf(InfrastructureError)
    })

    it('retorna not_found quando o evento não existe ou não está PENDING', async () => {
      expect(await processor.processByPublicId('inexistente')).toBe('not_found')

      const event = await createEvent(repository)
      repository.items[0].status = IOutboxEventStatus.SENDING
      expect(await processor.processByPublicId(event.publicId)).toBe('not_found')
      expect(mockQueueAdd).not.toHaveBeenCalled()
    })

    it('processa e retorna dispatched quando o evento está PENDING', async () => {
      const event = await createEvent(repository)

      const outcome = await processor.processByPublicId(event.publicId)

      expect(outcome).toBe('dispatched')
      expect(mockQueueAdd).toHaveBeenCalledOnce()
    })
  })

  describe('processSingleEvent', () => {
    it('caminho feliz: transiciona para SENDING, incrementa attempts e enfileira um job com jobId = publicId', async () => {
      const event = await createEvent(repository)
      event.dispatchVersion = 3
      event.attempts = 2
      const claimSpy = vi.spyOn(repository, 'claim')

      const outcome = await processor.processEventWithOutcome(event)

      expect(outcome).toBe('dispatched')
      expect(claimSpy).toHaveBeenCalledWith(expect.objectContaining({ expectedVersion: 3 }))
      expect(repository.items[0].status).toBe(IOutboxEventStatus.SENDING)
      expect(repository.items[0].attempts).toBe(3)
      expect(mockQueueAdd).toHaveBeenCalledOnce()
      expect(mockStuckRecoveredInc).not.toHaveBeenCalled()

      const [, dispatchData, opts] = mockQueueAdd.mock.calls[0]
      expect(dispatchData.publicId).toBe(event.publicId)
      expect(dispatchData.dispatchVersion).toBe(4)
      expect(dispatchData.attemptNumber).toBe(3)
      expect(dispatchData.emails).toHaveLength(2)
      expect('expiresAt' in dispatchData).toBe(false)
      expect(opts).toEqual({ jobId: event.publicId })
    })

    it('omite expectedVersion no claim quando event.dispatchVersion é undefined', async () => {
      const event = await createEvent(repository)
      event.dispatchVersion = undefined
      const claimSpy = vi.spyOn(repository, 'claim')

      const outcome = await processor.processEventWithOutcome(event)

      expect(outcome).toBe('dispatched')
      expect('expectedVersion' in claimSpy.mock.calls[0][0]).toBe(false)
      const [, dispatchData] = mockQueueAdd.mock.calls[0]
      expect(dispatchData.dispatchVersion).toBe(1)
    })

    it('sem pendingRecipients (lista vazia) despacha o lote completo sem logar aviso', async () => {
      const event = await createEvent(repository)

      await processor.processSingleEvent(event)

      const [, dispatchData] = mockQueueAdd.mock.calls[0]
      expect(dispatchData.emails).toHaveLength(2)
      expect(logger.warn).not.toHaveBeenCalled()
    })

    it('filtra permanentRecipientKeys por recipientKey (user) e por endereço (to), e tolera permanentRecipientKeys undefined', async () => {
      const eByKey = await createEvent(repository)
      eByKey.permanentRecipientKeys = ['user']
      await processor.processSingleEvent(eByKey)
      expect(mockQueueAdd.mock.calls[0][1].emails).toHaveLength(1)
      expect(mockQueueAdd.mock.calls[0][1].emails[0].to).toBe('admin@example.com')

      mockQueueAdd.mockClear()
      const eByEmail = await createEvent(repository)
      eByEmail.permanentRecipientKeys = ['admin@example.com']
      await processor.processSingleEvent(eByEmail)
      expect(mockQueueAdd.mock.calls[0][1].emails).toHaveLength(1)
      expect(mockQueueAdd.mock.calls[0][1].emails[0].to).toBe('joao@test.com')

      mockQueueAdd.mockClear()
      const eUndefinedPerm = await createEvent(repository)
      eUndefinedPerm.permanentRecipientKeys = undefined
      vi.spyOn(ContactEmailStrategy.prototype, 'buildUserEmail').mockResolvedValueOnce(
        ok({
          to: 'Stryker was here',
          subject: 'Teste',
          html: '<p>oi</p>',
          message: 'oi',
          recipientKey: 'user',
        }),
      )
      await processor.processSingleEvent(eUndefinedPerm)
      expect(mockQueueAdd.mock.calls[0][1].emails.map((m: { to: string }) => m.to)).toContain('Stryker was here')
    })

    describe('gate de backoff futuro (isFutureBackoff)', () => {
      it('adia evento PENDING com nextAttemptAt estritamente no futuro, mas despacha no limite exato, no passado ou em SENDING', async () => {
        vi.useFakeTimers({ now: new Date('2026-12-30T12:00:00.000Z') })
        try {
          const futureEvent = await createEvent(repository)
          futureEvent.nextAttemptAt = new Date('2026-12-30T12:00:00.001Z')
          expect(await processor.processEventWithOutcome(futureEvent)).toBe('deferred')
          expect(mockQueueAdd).not.toHaveBeenCalled()

          const exactNowEvent = await createEvent(repository)
          exactNowEvent.nextAttemptAt = new Date('2026-12-30T12:00:00.000Z')
          expect(await processor.processEventWithOutcome(exactNowEvent)).toBe('dispatched')
          expect(mockQueueAdd).toHaveBeenCalledTimes(1)

          const pastEvent = await createEvent(repository)
          pastEvent.nextAttemptAt = new Date('2026-12-30T11:59:59.999Z')
          expect(await processor.processEventWithOutcome(pastEvent)).toBe('dispatched')
          expect(mockQueueAdd).toHaveBeenCalledTimes(2)

          const sendingWithFutureBackoff = await createEvent(repository)
          sendingWithFutureBackoff.status = IOutboxEventStatus.SENDING
          sendingWithFutureBackoff.sendingAt = new Date('2026-12-30T11:00:00.000Z')
          sendingWithFutureBackoff.nextAttemptAt = new Date('2026-12-30T12:10:00.000Z')
          expect(
            await processor.processEventWithOutcome(sendingWithFutureBackoff, new Date('2026-12-30T11:55:00.000Z')),
          ).toBe('dispatched')
          expect(mockQueueAdd).toHaveBeenCalledTimes(3)
        } finally {
          vi.useRealTimers()
        }
      })
    })

    it('com pendingRecipients filtra o lote para despachar apenas o subconjunto (retry seletivo)', async () => {
      const event = await createEvent(repository)
      // Apenas o e-mail do staff (ADMIN_EMAIL) ficou pendente de um envio parcial anterior
      repository.items[0].pendingRecipients = ['admin@example.com']

      await processor.processSingleEvent(event)

      const [, dispatchData] = mockQueueAdd.mock.calls[0]
      expect(dispatchData.emails).toHaveLength(1)
      expect(dispatchData.emails[0].to).toBe('admin@example.com')
      expect(logger.warn).not.toHaveBeenCalledWith(expect.anything(), OUTBOX_LOGS.PENDING_RECIPIENTS_UNRESOLVED)
    })

    it('fallback defensivo: pendingRecipients sem correspondência despacha o lote completo e loga aviso', async () => {
      const event = await createEvent(repository)
      repository.items[0].pendingRecipients = ['ninguem@desconhecido.com']

      await processor.processSingleEvent(event)

      const [, dispatchData] = mockQueueAdd.mock.calls[0]
      expect(dispatchData.emails).toHaveLength(2)
      expect(logger.warn).toHaveBeenCalledWith({ publicId: event.publicId }, OUTBOX_LOGS.PENDING_RECIPIENTS_UNRESOLVED)
    })

    it('roteia payload com decisaoPorCristo para DecisionForChristEmailStrategy', async () => {
      const decisionSpy = vi.spyOn(DecisionForChristEmailStrategy.prototype, 'buildUserEmail')
      const event = await createEvent(repository, { decisaoPorCristo: true })

      await processor.processSingleEvent(event)

      expect(decisionSpy).toHaveBeenCalledOnce()
    })

    it('roteia payload sem decisaoPorCristo para ContactEmailStrategy', async () => {
      const contactSpy = vi.spyOn(ContactEmailStrategy.prototype, 'buildUserEmail')
      const event = await createEvent(repository)

      await processor.processSingleEvent(event)

      expect(contactSpy).toHaveBeenCalledOnce()
    })

    it('falha ao reivindicar CAS (claim falha): evento permanece inalterado, nada é enfileirado', async () => {
      const event = await createEvent(repository)
      repository.shouldFailOn.claim = true

      const outcome = await processor.processEventWithOutcome(event)

      expect(outcome).toBe('contention')
      expect(repository.items[0].status).toBe(IOutboxEventStatus.PENDING)
      expect(mockQueueAdd).not.toHaveBeenCalled()
      expect(logger.error).toHaveBeenCalledWith(
        { publicId: event.publicId, error: expect.any(InfrastructureError) },
        OUTBOX_LOGS.STATUS_UPDATE_FAILED,
      )
      expect(mockCaptureError).not.toHaveBeenCalled()
    })

    it('disputa de concorrência no CAS (claim retorna false): não enfileira e não altera status', async () => {
      const event = await createEvent(repository)
      vi.spyOn(repository, 'claim').mockResolvedValueOnce(ok(false))

      const outcome = await processor.processEventWithOutcome(event)

      expect(outcome).toBe('contention')
      expect(mockQueueAdd).not.toHaveBeenCalled()
      expect(logger.info).toHaveBeenCalledWith(
        { publicId: event.publicId },
        'Evento não reivindicado (já em processamento ou em disputa). Pulando.',
      )
    })

    it('falha no queue.add: reverte para PENDING, limpa sendingAt, sem captura no Sentry (retryable)', async () => {
      const event = await createEvent(repository)
      const queueError = new Error('redis indisponível')
      mockQueueAdd.mockRejectedValueOnce(queueError)

      const outcome = await processor.processEventWithOutcome(event)

      expect(outcome).toBe('reverted')
      expect(repository.items[0].status).toBe(IOutboxEventStatus.PENDING)
      expect(repository.items[0].sendingAt).toBeUndefined()
      expect(logger.error).toHaveBeenCalledWith(
        { publicId: event.publicId, error: queueError },
        OUTBOX_LOGS.DISPATCH_REVERTED,
      )
      expect(mockCaptureError).not.toHaveBeenCalled()
    })

    it('falha no queue.add na última tentativa (nextAttemptAt === null): marca terminal FAILED com ENQUEUE_FAILED', async () => {
      const event = await createEvent(repository, {
        attempts: OUTBOX_CONSTANTS.THRESHOLDS.MAX_DISPATCH_ATTEMPTS - 1,
      })
      const markTerminalSpy = vi.spyOn(repository, 'markTerminalFailed')
      const queueError = new Error('redis down on final attempt')
      mockQueueAdd.mockRejectedValueOnce(queueError)

      const outcome = await processor.processEventWithOutcome(event)

      expect(outcome).toBe('reverted')
      expect(markTerminalSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          publicId: event.publicId,
          expectedVersion: 1,
          fromStatus: IOutboxEventStatus.SENDING,
          lastErrorCode: OUTBOX_ERROR_CODES.ENQUEUE_FAILED,
        }),
      )
      expect(repository.items[0].status).toBe(IOutboxEventStatus.FAILED)
      expect(repository.items[0].lastErrorCode).toBe(OUTBOX_ERROR_CODES.ENQUEUE_FAILED)
      expect(logger.error).toHaveBeenCalledWith(
        { publicId: event.publicId, error: queueError },
        OUTBOX_LOGS.DISPATCH_REVERTED,
      )
    })

    it('falha no buildUserEmail: reverte para PENDING sem enfileirar e preserva o StrategyTestError no log', async () => {
      const strategyErr = new StrategyTestError()
      vi.spyOn(ContactEmailStrategy.prototype, 'buildUserEmail').mockResolvedValueOnce(err(strategyErr))
      const event = await createEvent(repository)

      await processor.processSingleEvent(event)

      expect(repository.items[0].status).toBe(IOutboxEventStatus.PENDING)
      expect(mockQueueAdd).not.toHaveBeenCalled()
      expect(logger.error).toHaveBeenCalledWith(
        { publicId: event.publicId, error: strategyErr },
        OUTBOX_LOGS.DISPATCH_REVERTED,
      )
    })

    it('falha no buildStaffEmail: reverte para PENDING sem enfileirar', async () => {
      vi.spyOn(ContactEmailStrategy.prototype, 'buildStaffEmail').mockResolvedValueOnce(err(new StrategyTestError()))
      const event = await createEvent(repository)

      await processor.processSingleEvent(event)

      expect(repository.items[0].status).toBe(IOutboxEventStatus.PENDING)
      expect(mockQueueAdd).not.toHaveBeenCalled()
    })

    it('falha no dispatch E na reversão: loga REVERT_FATAL sem lançar e captura no Sentry (linha fica SENDING para a recuperação)', async () => {
      const event = await createEvent(repository)
      mockQueueAdd.mockRejectedValueOnce(new Error('redis indisponível'))

      const revertError = new StrategyTestError()
      vi.spyOn(repository, 'revertSendingToPending').mockResolvedValueOnce(err(revertError))

      await expect(processor.processSingleEvent(event)).resolves.toBeUndefined()

      expect(repository.items[0].status).toBe(IOutboxEventStatus.SENDING)
      expect(logger.error).toHaveBeenCalledWith(
        { publicId: event.publicId, error: revertError },
        OUTBOX_LOGS.REVERT_FATAL,
      )
      expect(mockCaptureError).toHaveBeenCalledWith(revertError, { publicId: event.publicId })
    })

    describe('gate de expiração', () => {
      it('evento expirado: deleta a linha sem transicionar status nem enfileirar', async () => {
        const event = await createPasswordResetEvent(repository, new Date(Date.now() - 1000))
        const updateStatusSpy = vi.spyOn(repository, 'updateStatus')

        const outcome = await processor.processEventWithOutcome(event)

        expect(outcome).toBe('expired')
        expect(repository.items).toHaveLength(0)
        expect(updateStatusSpy).not.toHaveBeenCalled()
        expect(mockQueueAdd).not.toHaveBeenCalled()
        expect(logger.info).toHaveBeenCalledWith(
          { publicId: event.publicId, type: event.type },
          OUTBOX_LOGS.EXPIRED_EVENT_DELETED,
        )
      })

      it('evento com expiresAt exatamente igual a Date.now() é considerado expirado', async () => {
        vi.useFakeTimers({ now: new Date('2026-12-30T12:00:00.000Z') })
        try {
          const event = await createPasswordResetEvent(repository, new Date('2026-12-30T12:00:00.000Z'))

          const outcome = await processor.processEventWithOutcome(event)

          expect(outcome).toBe('expired')
          expect(repository.items).toHaveLength(0)
          expect(mockQueueAdd).not.toHaveBeenCalled()
        } finally {
          vi.useRealTimers()
        }
      })

      it('evento expirado vindo do Pub/Sub (expiresAt serializado como string): mesmo comportamento', async () => {
        const event = await createPasswordResetEvent(repository, new Date(Date.now() - 1000))
        // Simula a serialização JSON do OutboxSignal: datas viram strings ISO
        const serialized = JSON.parse(JSON.stringify(event)) as IOutboxEvent

        await processor.processSingleEvent(serialized)

        expect(repository.items).toHaveLength(0)
        expect(mockQueueAdd).not.toHaveBeenCalled()
      })

      it('falha ao deletar evento expirado: loga, captura no Sentry e não despacha', async () => {
        const event = await createPasswordResetEvent(repository, new Date(Date.now() - 1000))
        repository.shouldFailOn.delete = true

        await expect(processor.processSingleEvent(event)).resolves.toBeUndefined()

        expect(logger.error).toHaveBeenCalledWith(
          { publicId: event.publicId, error: expect.any(InfrastructureError) },
          OUTBOX_LOGS.EXPIRED_EVENT_DELETE_ERROR,
        )
        expect(mockCaptureError).toHaveBeenCalledWith(expect.anything(), { publicId: event.publicId })
        expect(mockQueueAdd).not.toHaveBeenCalled()
        expect(repository.items[0].status).toBe(IOutboxEventStatus.PENDING)
      })

      it('evento com expiresAt futuro: despacha normalmente com expiresAt ISO no job data', async () => {
        const expiresAt = new Date(Date.now() + 15 * 60 * 1000)
        const event = await createPasswordResetEvent(repository, expiresAt)

        await processor.processSingleEvent(event)

        expect(mockQueueAdd).toHaveBeenCalledOnce()
        const [, dispatchData] = mockQueueAdd.mock.calls[0]
        expect(dispatchData.expiresAt).toBe(expiresAt.toISOString())
      })
    })

    describe('roteamento por tipo via registry', () => {
      it('PasswordResetRequested: enfileira um único e-mail com jobOptions de backoff fixo', async () => {
        const event = await createPasswordResetEvent(repository, new Date(Date.now() + 15 * 60 * 1000))

        await processor.processSingleEvent(event)

        expect(repository.items[0].status).toBe(IOutboxEventStatus.SENDING)
        expect(mockQueueAdd).toHaveBeenCalledOnce()

        const [, dispatchData, opts] = mockQueueAdd.mock.calls[0]
        expect(dispatchData.emails).toHaveLength(1)
        expect(dispatchData.emails[0].to).toBe('joao@test.com')
        expect(opts).toEqual({
          jobId: event.publicId,
          attempts: PASSWORD_RESET_CONSTANTS.JOB_ATTEMPTS,
          backoff: { type: 'fixed', delay: PASSWORD_RESET_CONSTANTS.JOB_BACKOFF_DELAY_MS },
        })
      })

      it('tipo de evento desconhecido: reverte para PENDING sem enfileirar e propaga o erro do registry no log', async () => {
        const event = await createEvent(repository)
        repository.items[0].type = 'TipoInexistente'
        event.type = 'TipoInexistente'

        await processor.processSingleEvent(event)

        expect(repository.items[0].status).toBe(IOutboxEventStatus.PENDING)
        expect(mockQueueAdd).not.toHaveBeenCalled()
        expect(logger.error).toHaveBeenCalledWith(
          { publicId: event.publicId, error: expect.any(InfrastructureError) },
          OUTBOX_LOGS.DISPATCH_REVERTED,
        )
      })
    })

    describe('limite de tentativas de despacho (poison message)', () => {
      it('attempts = MAX - 1: processa normalmente', async () => {
        const event = await createEvent(repository, {
          attempts: OUTBOX_CONSTANTS.THRESHOLDS.MAX_DISPATCH_ATTEMPTS - 1,
        })

        await processor.processSingleEvent(event)

        expect(repository.items[0].status).toBe(IOutboxEventStatus.SENDING)
        expect(mockQueueAdd).toHaveBeenCalledOnce()
      })

      it('attempts = MAX: marca FAILED sem enfileirar e captura no Sentry (poison message)', async () => {
        const event = await createEvent(repository, {
          attempts: OUTBOX_CONSTANTS.THRESHOLDS.MAX_DISPATCH_ATTEMPTS,
        })

        const outcome = await processor.processEventWithOutcome(event)

        expect(outcome).toBe('terminal')
        expect(repository.items[0].status).toBe(IOutboxEventStatus.FAILED)
        expect(mockQueueAdd).not.toHaveBeenCalled()
        expect(logger.warn).toHaveBeenCalledWith(
          { publicId: event.publicId, attempts: event.attempts },
          OUTBOX_LOGS.MARKED_FAILED,
        )
        expect(mockCaptureError).toHaveBeenCalledWith(expect.any(Error), {
          publicId: event.publicId,
          attempts: event.attempts,
        })
      })

      it('attempts > MAX: marca FAILED sem enfileirar', async () => {
        const event = await createEvent(repository, {
          attempts: OUTBOX_CONSTANTS.THRESHOLDS.MAX_DISPATCH_ATTEMPTS + 1,
        })

        await processor.processSingleEvent(event)

        expect(repository.items[0].status).toBe(IOutboxEventStatus.FAILED)
        expect(mockQueueAdd).not.toHaveBeenCalled()
      })

      it('marca FAILED preserva a linha (estado terminal, não deleta)', async () => {
        const event = await createEvent(repository, {
          attempts: OUTBOX_CONSTANTS.THRESHOLDS.MAX_DISPATCH_ATTEMPTS,
        })

        await processor.processSingleEvent(event)

        expect(repository.items).toHaveLength(1)
      })

      it('falha ao marcar FAILED: loga FAILED_MARK_ERROR sem lançar e captura no Sentry', async () => {
        const event = await createEvent(repository, {
          attempts: OUTBOX_CONSTANTS.THRESHOLDS.MAX_DISPATCH_ATTEMPTS,
        })
        repository.shouldFailOn.updateStatus = true

        await expect(processor.processSingleEvent(event)).resolves.toBeUndefined()

        expect(logger.error).toHaveBeenCalledWith(
          { publicId: event.publicId, error: expect.any(InfrastructureError) },
          OUTBOX_LOGS.FAILED_MARK_ERROR,
        )
        expect(mockQueueAdd).not.toHaveBeenCalled()
        expect(mockCaptureError).toHaveBeenCalledWith(expect.anything(), { publicId: event.publicId })
      })
    })
  })

  describe('processPendingEvents', () => {
    it('lock não adquirido: retorna sem consultar eventos', async () => {
      const findPendingSpy = vi.spyOn(repository, 'findPending')
      mockAcquire.mockResolvedValueOnce(null)

      await processor.processPendingEvents()

      expect(findPendingSpy).not.toHaveBeenCalled()
      expect(logger.warn).toHaveBeenCalledWith(OUTBOX_LOGS.SKIPPED_ANOTHER_RUNNING)
      expect(mockRelease).not.toHaveBeenCalled()
    })

    it('falha ao buscar pendentes: sobe para o worker, que repete e alerta, e libera o lock', async () => {
      repository.shouldFailOn.findPending = true

      await expect(processor.processPendingEvents()).rejects.toBeInstanceOf(InfrastructureError)

      expect(mockRelease).toHaveBeenCalledOnce()
    })

    it('lista vazia: retorna cedo sem enfileirar, sem logar e libera o lock', async () => {
      await processor.processPendingEvents()

      expect(mockQueueAdd).not.toHaveBeenCalled()
      expect(logger.info).not.toHaveBeenCalled()
      expect(mockRelease).toHaveBeenCalledOnce()
    })

    it('N eventos pendentes: processa todos, renova o lock por evento e libera ao final', async () => {
      await createEvent(repository)
      await createEvent(repository)
      await createEvent(repository)

      await processor.processPendingEvents()

      expect(logger.info).toHaveBeenCalledWith('Processando 3 eventos pendentes da Outbox...')
      expect(mockQueueAdd).toHaveBeenCalledTimes(3)
      expect(mockRenew).toHaveBeenCalledTimes(3)
      expect(mockRelease).toHaveBeenCalledOnce()
      expect(repository.items.every((e) => e.status === IOutboxEventStatus.SENDING)).toBe(true)
    })

    it('falha de dispatch em um evento não impede o processamento dos demais', async () => {
      await createEvent(repository)
      await createEvent(repository)
      mockQueueAdd.mockRejectedValueOnce(new Error('falha pontual'))

      await processor.processPendingEvents()

      expect(mockQueueAdd).toHaveBeenCalledTimes(2)
      expect(repository.items[0].status).toBe(IOutboxEventStatus.PENDING)
      expect(repository.items[1].status).toBe(IOutboxEventStatus.SENDING)
    })

    it('erro inesperado no loop (renew rejeita): sobe para o worker e ainda libera o lock', async () => {
      await createEvent(repository)
      mockRenew.mockRejectedValueOnce(new Error('conexão perdida'))

      await expect(processor.processPendingEvents()).rejects.toThrow('conexão perdida')

      expect(mockRelease).toHaveBeenCalledOnce()
    })
  })

  describe('processStuckSendingEvents', () => {
    async function createStuckEvent(overrides?: { attempts?: number }): Promise<IOutboxEvent> {
      const event = await createEvent(repository)
      await repository.updateStatus(event.publicId, IOutboxEventStatus.SENDING)
      const item = repository.items.find((e) => e.publicId === event.publicId)!
      item.sendingAt = new Date(Date.now() - 2 * OUTBOX_CONSTANTS.THRESHOLDS.STUCK_SENDING_MS)
      if (overrides?.attempts !== undefined) {
        item.attempts = overrides.attempts
      }
      return item
    }

    it('lock não adquirido: retorna sem consultar eventos travados', async () => {
      const findStuckSpy = vi.spyOn(repository, 'findStuck')
      mockAcquire.mockResolvedValueOnce(null)

      await processor.processStuckSendingEvents()

      expect(findStuckSpy).not.toHaveBeenCalled()
    })

    it('usa o corte de STUCK_SENDING_MS (15 min) e o limite STUCK_FETCH_LIMIT', async () => {
      const findStuckSpy = vi.spyOn(repository, 'findStuck')
      const before = Date.now()

      await processor.processStuckSendingEvents()

      expect(findStuckSpy).toHaveBeenCalledOnce()
      const [threshold, limit] = findStuckSpy.mock.calls[0]
      const expected = before - OUTBOX_CONSTANTS.THRESHOLDS.STUCK_SENDING_MS
      expect(Math.abs(threshold.getTime() - expected)).toBeLessThan(5_000)
      expect(limit).toBe(OUTBOX_CONSTANTS.THRESHOLDS.STUCK_FETCH_LIMIT)
    })

    it('falha ao buscar travados: sobe para o worker, que repete e alerta, e libera o lock', async () => {
      repository.shouldFailOn.findStuck = true

      await expect(processor.processStuckSendingEvents()).rejects.toBeInstanceOf(InfrastructureError)

      expect(mockRelease).toHaveBeenCalledOnce()
    })

    it('erro inesperado no loop de recuperação (renew rejeita): sobe para o worker e ainda libera o lock', async () => {
      const stuck = await createEvent(repository)
      await repository.updateStatus(stuck.publicId, IOutboxEventStatus.SENDING)
      repository.items[0].sendingAt = new Date(Date.now() - 2 * OUTBOX_CONSTANTS.THRESHOLDS.STUCK_SENDING_MS)
      mockRenew.mockRejectedValueOnce(new Error('conexão perdida'))

      await expect(processor.processStuckSendingEvents()).rejects.toThrow('conexão perdida')

      expect(mockRelease).toHaveBeenCalledOnce()
    })

    it('nenhum evento travado: não processa nada nem loga warn', async () => {
      await processor.processStuckSendingEvents()

      expect(mockQueueAdd).not.toHaveBeenCalled()
      expect(logger.warn).not.toHaveBeenCalled()
      expect(mockRelease).toHaveBeenCalledOnce()
    })

    it('re-despacha evento travado, incrementando attempts e registrando métrica de recuperação', async () => {
      const stuck = await createStuckEvent()
      const attemptsBefore = stuck.attempts

      await processor.processStuckSendingEvents()

      expect(logger.warn).toHaveBeenCalledWith('Encontrados 1 eventos travados em SENDING. Iniciando recuperação...')
      expect(mockQueueAdd).toHaveBeenCalledOnce()
      expect(mockStuckRecoveredInc).toHaveBeenCalledOnce()
      expect(repository.items[0].attempts).toBe(attemptsBefore + 1)
      expect(repository.items[0].status).toBe(IOutboxEventStatus.SENDING)
    })

    it('evento travado que atingiu o limite vira FAILED em vez de ser re-despachado (regressão poison loop)', async () => {
      await createStuckEvent({ attempts: OUTBOX_CONSTANTS.THRESHOLDS.MAX_DISPATCH_ATTEMPTS })

      await processor.processStuckSendingEvents()

      expect(mockQueueAdd).not.toHaveBeenCalled()
      expect(repository.items[0].status).toBe(IOutboxEventStatus.FAILED)
    })

    it('libera o lock mesmo quando o processamento de um evento travado falha', async () => {
      await createStuckEvent()
      mockQueueAdd.mockRejectedValueOnce(new Error('falha pontual'))

      await processor.processStuckSendingEvents()

      expect(mockRelease).toHaveBeenCalledOnce()
    })
  })
})
