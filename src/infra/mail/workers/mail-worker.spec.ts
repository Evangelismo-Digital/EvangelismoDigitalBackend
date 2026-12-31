import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
const mockWorkerConstructor = vi.fn()
const mockWorkerOn = vi.fn()

vi.mock('@config/env/index', () => ({
  env: {
    MAIL_RATE_LIMIT_MAX: 2,
    MAIL_RATE_LIMIT_DURATION_MS: 1000,
  },
}))

vi.mock('bullmq', async (importOriginal) => {
  const actual = await importOriginal<typeof import('bullmq')>()
  return {
    ...actual,
    Worker: class {
      on = mockWorkerOn
      constructor(name: string, processor: unknown, opts: unknown) {
        mockWorkerConstructor(name, processor, opts)
      }
    },
  }
})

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

const mockRedisSet = vi.fn()
const mockRedisGet = vi.fn()
const mockRedisDel = vi.fn()

vi.mock('@infra/redis/clients/clients', () => ({
  getRedisCache: () => ({ set: mockRedisSet, get: mockRedisGet, del: mockRedisDel }),
  createWorkerConnection: () => ({}),
}))

vi.mock('@infra/redis/connections/redis-bullMQ-connection', () => ({
  attachRedisLogger: vi.fn(),
}))

vi.mock('@infra/redis/connections/log-worker-errors', () => ({
  logWorkerErrors: vi.fn(),
}))

const mockSendEmailExecute = vi.fn()

vi.mock('@infra/mail/factories/make-send-email.service', () => ({
  makeSendEmailUseCase: () => ({ execute: mockSendEmailExecute }),
}))

const mockCaptureError = vi.fn()

vi.mock('@infra/sentry/capture', () => ({
  captureError: (...args: unknown[]) => mockCaptureError(...args),
}))

const { mockSentInc, mockFailedInc, mockSkippedInc, mockDurationStartTimer, mockPermanentRejectionsInc, metricsState } =
  vi.hoisted(() => ({
    mockSentInc: vi.fn(),
    mockFailedInc: vi.fn(),
    mockSkippedInc: vi.fn(),
    mockDurationStartTimer: vi.fn(),
    mockPermanentRejectionsInc: vi.fn(),
    metricsState: { enabled: true },
  }))

vi.mock('@infra/metrics/email-metrics', () => ({
  get collectMetricsEmailsSent() {
    return metricsState.enabled ? { inc: (...args: unknown[]) => mockSentInc(...args) } : null
  },
  get collectMetricsEmailsFailed() {
    return metricsState.enabled ? { inc: (...args: unknown[]) => mockFailedInc(...args) } : null
  },
  get collectMetricsEmailsSkipped() {
    return metricsState.enabled ? { inc: (...args: unknown[]) => mockSkippedInc(...args) } : null
  },
  get collectMetricsEmailBatchDuration() {
    return metricsState.enabled ? { startTimer: () => mockDurationStartTimer() } : null
  },
  get collectMetricsEmailsPermanentRejections() {
    return metricsState.enabled ? { inc: (...args: unknown[]) => mockPermanentRejectionsInc(...args) } : null
  },
}))

import { Job, UnrecoverableError } from 'bullmq'
import {
  createMailJobProcessor,
  createJobFailureHandler,
  startMailWorker,
  isPermanentSmtpError,
  extractCandidates,
  isUnrecoverable,
} from './mail-worker'
import { IOutboxRepository, IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { IOutboxDispatchData } from '@infra/outbox/interfaces/outbox-dispatch-data.interface'
import { ok, err } from '@common/utils/result'
import { SmtpDispatchError } from '@infra/mail/errors/smtp-dispatch-error'
import { JobAlreadyProcessingError } from '@infra/mail/errors/job-already-processing-error'
import { InfrastructureError } from '@common/errors/infrastructure-error'
import { logger } from '@infra/logger'
import { WORKER_LOGS } from '@common/messages/constants/logs/worker'
import { REDIS_CONSTANTS } from '@common/messages/constants/redis/redis'
import { WORKER_CONSTANTS } from '@common/messages/constants/workers/workers'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { attachRedisLogger } from '@infra/redis/connections/redis-bullMQ-connection'
import { logWorkerErrors } from '@infra/redis/connections/log-worker-errors'
import { OUTBOX_ERROR_CODES } from '@infra/outbox/policies/outbox-retry-policy'
import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import type { IMailChannelControlRepository } from '@infra/mail/repositories/mail-channel-control-repository.interface'
import type { IEmailSuppressionRepository } from '@infra/mail/repositories/email-suppression-repository.interface'

class InfraTestError extends InfrastructureError {
  constructor() {
    super({ code: 'INFRA_TEST_ERROR', message: 'falha de infra injetada' })
  }
}

const PUBLIC_ID = 'evt-123'
const IDEMPOTENCY_KEY = `${REDIS_CONSTANTS.KEYS.IDEMPOTENCY_EMAIL_PREFIX}${PUBLIC_ID}`

const emailUser = { to: 'user@test.com', subject: 'a', message: 'a', html: '<p>a</p>' }
const emailStaff = { to: 'staff@test.com', subject: 'b', message: 'b', html: '<p>b</p>' }

function makeJob(
  overrides?: Partial<{
    emails: unknown[]
    attemptsMade: number
    attempts?: number
    expiresAt: string
    dispatchVersion?: number
    attemptNumber?: number
  }>,
) {
  return {
    id: 'job-1',
    data: {
      publicId: PUBLIC_ID,
      emails: overrides?.emails ?? [emailUser, emailStaff],
      ...(overrides?.expiresAt ? { expiresAt: overrides.expiresAt } : {}),
      ...(overrides?.dispatchVersion !== undefined ? { dispatchVersion: overrides.dispatchVersion } : {}),
      ...(overrides?.attemptNumber !== undefined ? { attemptNumber: overrides.attemptNumber } : {}),
    },
    attemptsMade: overrides?.attemptsMade ?? 1,
    opts: { attempts: overrides && 'attempts' in overrides ? overrides.attempts : 3 },
    updateData: vi.fn().mockResolvedValue(undefined),
  } as unknown as Job<IOutboxDispatchData>
}

function makeRepository() {
  return {
    delete: vi.fn().mockResolvedValue(ok(undefined)),
    updateStatus: vi.fn().mockResolvedValue(ok(undefined)),
    updatePendingRecipients: vi.fn().mockResolvedValue(ok(undefined)),
  }
}

describe('createMailJobProcessor', () => {
  let repository: ReturnType<typeof makeRepository>
  let processor: (job: Job<IOutboxDispatchData>) => Promise<void>

  beforeEach(() => {
    vi.clearAllMocks()
    repository = makeRepository()
    processor = createMailJobProcessor(repository as unknown as IOutboxRepository)

    mockRedisSet.mockResolvedValue('OK')
    mockRedisGet.mockResolvedValue(null)
    mockRedisDel.mockResolvedValue(1)
    mockSendEmailExecute.mockResolvedValue(ok({}))
    metricsState.enabled = true
    mockDurationStartTimer.mockReturnValue(vi.fn())
  })

  describe('gate de expiração', () => {
    it('job expirado: deleta a linha do outbox sem enviar e-mail e sem tocar na chave de idempotência', async () => {
      const expiresAt = new Date(Date.now() - 1000).toISOString()

      await expect(processor(makeJob({ expiresAt }))).resolves.toBeUndefined()

      expect(mockSendEmailExecute).not.toHaveBeenCalled()
      expect(mockRedisSet).not.toHaveBeenCalled()
      expect(mockRedisDel).not.toHaveBeenCalled()
      expect(repository.delete).toHaveBeenCalledWith(PUBLIC_ID)
      expect(logger.warn).toHaveBeenCalledWith(WORKER_LOGS.EXPIRED_JOB_SKIPPED)
    })

    it('job expirado com delete falhando: lança para o BullMQ re-tentar apenas o delete', async () => {
      const infraError = new InfraTestError()
      repository.delete.mockResolvedValueOnce(err(infraError))

      await expect(processor(makeJob({ expiresAt: new Date(Date.now() - 1000).toISOString() }))).rejects.toBe(
        infraError,
      )

      expect(mockSendEmailExecute).not.toHaveBeenCalled()
    })

    it('job com expiresAt futuro: processa normalmente', async () => {
      await processor(makeJob({ expiresAt: new Date(Date.now() + 60_000).toISOString() }))

      expect(mockSendEmailExecute).toHaveBeenCalledTimes(2)
      expect(repository.delete).toHaveBeenCalledWith(PUBLIC_ID)
    })

    it('job com expiresAt exatamente agora: considerado expirado', async () => {
      vi.useFakeTimers()
      const now = new Date('2026-10-15T12:00:00.000Z')
      vi.setSystemTime(now)

      await expect(processor(makeJob({ expiresAt: now.toISOString() }))).resolves.toBeUndefined()

      expect(mockSendEmailExecute).not.toHaveBeenCalled()
      expect(repository.delete).toHaveBeenCalledWith(PUBLIC_ID)
      vi.useRealTimers()
    })
  })

  describe('aquisição de idempotência', () => {
    it('job novo: adquire a chave com NX, valor processing e TTL de processamento', async () => {
      await processor(makeJob())

      expect(mockRedisSet).toHaveBeenNthCalledWith(
        1,
        IDEMPOTENCY_KEY,
        'processing',
        'EX',
        WORKER_CONSTANTS.IDEMPOTENCY_TTL.PROCESSING_SECONDS,
        'NX',
      )
    })

    it('chave já existe como completed: apenas deleta o outbox, sem reenviar e sem apagar a chave', async () => {
      mockRedisSet.mockResolvedValueOnce(null)
      mockRedisGet.mockResolvedValueOnce('completed')

      await processor(makeJob())

      expect(mockSendEmailExecute).not.toHaveBeenCalled()
      expect(repository.delete).toHaveBeenCalledWith(PUBLIC_ID)
      expect(mockRedisDel).not.toHaveBeenCalled()
      expect(logger.warn).toHaveBeenCalledWith(WORKER_LOGS.BATCH_ALREADY_SENT)
    })

    it('chave completed e delete falha: lança para o BullMQ tentar a limpeza de novo, sem apagar a chave', async () => {
      mockRedisSet.mockResolvedValueOnce(null)
      mockRedisGet.mockResolvedValueOnce('completed')
      const infraError = new InfraTestError()
      repository.delete.mockResolvedValueOnce(err(infraError))

      await expect(processor(makeJob())).rejects.toBe(infraError)

      expect(mockSendEmailExecute).not.toHaveBeenCalled()
      expect(mockRedisDel).not.toHaveBeenCalled()
    })

    it('chave em processing por outro consumidor: lança JobAlreadyProcessingError sem enviar', async () => {
      mockRedisSet.mockResolvedValueOnce(null)
      mockRedisGet.mockResolvedValueOnce('processing')

      await expect(processor(makeJob())).rejects.toBeInstanceOf(JobAlreadyProcessingError)

      expect(mockSendEmailExecute).not.toHaveBeenCalled()
      expect(mockRedisDel).not.toHaveBeenCalled()
    })

    it('NX falha mas a chave expirou entre o SET e o GET: lança JobAlreadyProcessingError (comportamento documentado)', async () => {
      mockRedisSet.mockResolvedValueOnce(null)
      mockRedisGet.mockResolvedValueOnce(null)

      await expect(processor(makeJob())).rejects.toBeInstanceOf(JobAlreadyProcessingError)
    })
  })

  describe('fase de envio', () => {
    it('sucesso: envia todos, grava completed com TTL longo e só então deleta o outbox, sem apagar a chave', async () => {
      await processor(makeJob())

      expect(logger.child).toHaveBeenCalledWith({ jobId: 'job-1', publicId: PUBLIC_ID })
      expect(logger.info).toHaveBeenCalledWith('Processando lote de 2 e-mails...')
      expect(logger.info).toHaveBeenCalledWith('Lote de e-mails processado com sucesso.')
      expect(logger.info).toHaveBeenCalledWith('OutboxEvent deletado com sucesso do banco de dados')
      expect(mockSentInc).toHaveBeenCalledWith(2)
      expect(mockPermanentRejectionsInc).not.toHaveBeenCalled()

      expect(mockSendEmailExecute).toHaveBeenCalledTimes(2)
      expect(mockRedisSet).toHaveBeenNthCalledWith(
        2,
        IDEMPOTENCY_KEY,
        'completed',
        'EX',
        WORKER_CONSTANTS.IDEMPOTENCY_TTL.COMPLETED_SECONDS,
      )
      expect(repository.delete).toHaveBeenCalledWith(PUBLIC_ID)
      expect(mockRedisDel).not.toHaveBeenCalled()

      // ordem: completed gravado ANTES da deleção do outbox
      const completedOrder = mockRedisSet.mock.invocationCallOrder[1]
      const deleteOrder = repository.delete.mock.invocationCallOrder[0]
      expect(completedOrder).toBeLessThan(deleteOrder)
    })

    it('lote com um único e-mail (formato do password-reset) funciona', async () => {
      await processor(makeJob({ emails: [emailUser] }))

      expect(mockSendEmailExecute).toHaveBeenCalledTimes(1)
      expect(repository.delete).toHaveBeenCalledWith(PUBLIC_ID)
    })

    it('falha parcial (primeiro falha, segundo envia): apaga a chave processing, relança e não deleta o outbox', async () => {
      const smtpError = new SmtpDispatchError(new Error('smtp caiu'))
      mockSendEmailExecute.mockResolvedValueOnce(err(smtpError)).mockResolvedValueOnce(ok({}))

      await expect(processor(makeJob())).rejects.toBe(smtpError)

      expect(mockRedisDel).toHaveBeenCalledWith(IDEMPOTENCY_KEY)
      expect(repository.delete).not.toHaveBeenCalled()
      // 'completed' nunca foi gravado
      expect(mockRedisSet).toHaveBeenCalledTimes(1)
    })

    it('falha parcial: loga warn com contagem de sucessos/falhas (Promise.allSettled)', async () => {
      const smtpError = new SmtpDispatchError(new Error('smtp caiu'))
      mockSendEmailExecute.mockResolvedValueOnce(ok({})).mockResolvedValueOnce(err(smtpError))

      await expect(processor(makeJob())).rejects.toBe(smtpError)

      expect(logger.warn).toHaveBeenCalledWith({ successCount: 1, failureCount: 1 }, WORKER_LOGS.PARTIAL_BATCH_FAILURE)
    })

    it('falha total: não loga o warn de falha parcial e não incrementa metric de emails enviados', async () => {
      mockSendEmailExecute.mockResolvedValue(err(new SmtpDispatchError(new Error('smtp caiu'))))

      await expect(processor(makeJob())).rejects.toBeInstanceOf(SmtpDispatchError)

      expect(logger.warn).not.toHaveBeenCalledWith(expect.anything(), WORKER_LOGS.PARTIAL_BATCH_FAILURE)
      expect(mockSentInc).not.toHaveBeenCalled()
      expect(mockPermanentRejectionsInc).not.toHaveBeenCalled()
    })

    it('falha parcial: persiste apenas os destinatários que falharam no banco e no payload do BullMQ', async () => {
      const smtpError = new SmtpDispatchError(new Error('smtp caiu'))
      // emailUser falha, emailStaff envia
      mockSendEmailExecute.mockResolvedValueOnce(err(smtpError)).mockResolvedValueOnce(ok({}))
      const job = makeJob()

      await expect(processor(job)).rejects.toBe(smtpError)

      expect(repository.updatePendingRecipients).toHaveBeenCalledWith(PUBLIC_ID, [emailUser.to])
      expect(job.updateData).toHaveBeenCalledWith({ ...job.data, emails: [emailUser] })
    })

    it('falha parcial no envio de staff (Brevo 429): re-tenta apenas o e-mail da equipe sem reenviar ao visitante', async () => {
      const staffEmail = { ...emailStaff, to: 'equipe@apologetia.com.br' }
      const brevoTransientError = new SmtpDispatchError(new Error('Brevo API HTTP 429: Rate limited'))

      mockSendEmailExecute.mockResolvedValueOnce(ok({})).mockResolvedValueOnce(err(brevoTransientError))

      const job = makeJob({ emails: [emailUser, staffEmail] })

      await expect(processor(job)).rejects.toBe(brevoTransientError)

      expect(repository.updatePendingRecipients).toHaveBeenCalledWith(PUBLIC_ID, ['equipe@apologetia.com.br'])
      expect(job.updateData).toHaveBeenCalledWith({ ...job.data, emails: [staffEmail] })
    })

    it('falha total: não persiste destinatários pendentes (gate de falha parcial)', async () => {
      mockSendEmailExecute.mockResolvedValue(err(new SmtpDispatchError(new Error('smtp caiu'))))
      const job = makeJob()

      await expect(processor(job)).rejects.toBeInstanceOf(SmtpDispatchError)

      expect(repository.updatePendingRecipients).not.toHaveBeenCalled()
      expect(job.updateData).not.toHaveBeenCalled()
    })

    it('falha parcial best-effort: se o banco falhar, loga, NÃO atualiza o BullMQ e ainda relança o erro SMTP', async () => {
      const smtpError = new SmtpDispatchError(new Error('smtp caiu'))
      mockSendEmailExecute.mockResolvedValueOnce(err(smtpError)).mockResolvedValueOnce(ok({}))
      repository.updatePendingRecipients.mockResolvedValueOnce(err(new InfraTestError()))
      const job = makeJob()

      await expect(processor(job)).rejects.toBe(smtpError)

      expect(logger.error).toHaveBeenCalledWith({ publicId: PUBLIC_ID }, WORKER_LOGS.PENDING_RECIPIENTS_UPDATE_FAILED)
      expect(job.updateData).not.toHaveBeenCalled()
    })

    it('falha parcial best-effort: se job.updateData estourar, loga e ainda relança o erro SMTP', async () => {
      const smtpError = new SmtpDispatchError(new Error('smtp caiu'))
      mockSendEmailExecute.mockResolvedValueOnce(err(smtpError)).mockResolvedValueOnce(ok({}))
      const job = makeJob()
      ;(job.updateData as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('redis caiu'))

      await expect(processor(job)).rejects.toBe(smtpError)

      expect(repository.updatePendingRecipients).toHaveBeenCalledWith(PUBLIC_ID, [emailUser.to])
      expect(logger.error).toHaveBeenCalledWith({ publicId: PUBLIC_ID }, WORKER_LOGS.JOB_DATA_UPDATE_FAILED)
    })

    it('mistura de rejeição inesperada e Result err: todos os envios são aguardados antes de relançar', async () => {
      mockSendEmailExecute
        .mockRejectedValueOnce(new Error('estouro inesperado'))
        .mockResolvedValueOnce(err(new SmtpDispatchError(new Error('smtp caiu'))))

      await expect(processor(makeJob())).rejects.toBeInstanceOf(SmtpDispatchError)

      expect(mockSendEmailExecute).toHaveBeenCalledTimes(2)
      expect(mockRedisDel).toHaveBeenCalledWith(IDEMPOTENCY_KEY)
    })

    it('falha total: apaga a chave e relança sem deletar o outbox', async () => {
      const smtpError = new SmtpDispatchError(new Error('smtp caiu'))
      mockSendEmailExecute.mockResolvedValue(err(smtpError))

      await expect(processor(makeJob())).rejects.toBe(smtpError)

      expect(mockRedisDel).toHaveBeenCalledWith(IDEMPOTENCY_KEY)
      expect(repository.delete).not.toHaveBeenCalled()
    })

    it('rejeição inesperada no envio (não-Result): apaga a chave e embrulha em SmtpDispatchError', async () => {
      mockSendEmailExecute.mockRejectedValueOnce(new Error('estouro inesperado'))

      await expect(processor(makeJob())).rejects.toBeInstanceOf(SmtpDispatchError)

      expect(mockRedisDel).toHaveBeenCalledWith(IDEMPOTENCY_KEY)
      expect(repository.delete).not.toHaveBeenCalled()
    })

    it('falha ao gravar completed (Redis fora): apaga a chave, relança e não deleta o outbox (at-least-once)', async () => {
      mockRedisSet
        .mockResolvedValueOnce('OK') // aquisição NX
        .mockRejectedValueOnce(new Error('redis fora')) // gravação do completed

      await expect(processor(makeJob())).rejects.toBeInstanceOf(SmtpDispatchError)

      expect(mockRedisDel).toHaveBeenCalledWith(IDEMPOTENCY_KEY)
      expect(repository.delete).not.toHaveBeenCalled()
    })

    describe('tratamento de rejeição permanente vs transitória SMTP', () => {
      it('erro 5xx do SMTP (ex: 550 Mailbox unavailable): lança UnrecoverableError para abortar retries', async () => {
        const permanentError = Object.assign(new Error('550 Mailbox unavailable'), {
          responseCode: 550,
          response: '550 5.1.1 User unknown',
        })
        mockSendEmailExecute.mockResolvedValueOnce(err(new SmtpDispatchError(permanentError)))

        const job = makeJob({ emails: [emailUser] })
        await expect(processor(job)).rejects.toThrow(UnrecoverableError)
        expect(mockRedisDel).toHaveBeenCalledWith(IDEMPOTENCY_KEY)
      })

      it('erro EENVELOPE do Nodemailer (destinatário inválido): lança UnrecoverableError', async () => {
        const envelopeError = Object.assign(new Error('Recipient rejected'), {
          code: 'EENVELOPE',
          responseCode: 553,
        })
        mockSendEmailExecute.mockResolvedValueOnce(err(new SmtpDispatchError(envelopeError)))

        const job = makeJob({ emails: [emailUser] })
        await expect(processor(job)).rejects.toThrow(UnrecoverableError)
        expect(mockRedisDel).toHaveBeenCalledWith(IDEMPOTENCY_KEY)
      })

      it('erro transitório 4xx (ex: 421 Service not available): lança SmtpDispatchError normal para acionar retry', async () => {
        const transientError = Object.assign(new Error('421 Service not available'), {
          responseCode: 421,
        })
        mockSendEmailExecute.mockResolvedValueOnce(err(new SmtpDispatchError(transientError)))

        const job = makeJob({ emails: [emailUser] })
        const thrownError = await processor(job).catch((e: unknown) => e)
        expect(thrownError).toBeInstanceOf(SmtpDispatchError)
        expect(thrownError).not.toBeInstanceOf(UnrecoverableError)
        expect(mockRedisDel).toHaveBeenCalledWith(IDEMPOTENCY_KEY)
      })

      it('lote misto (1 permanente 550 e 1 transitório 421): lança SmtpDispatchError pois nem todas as falhas são permanentes', async () => {
        const permanentError = Object.assign(new Error('550 User unknown'), { responseCode: 550 })
        const transientError = Object.assign(new Error('421 Service unavailable'), { responseCode: 421 })

        mockSendEmailExecute
          .mockResolvedValueOnce(err(new SmtpDispatchError(permanentError)))
          .mockResolvedValueOnce(err(new SmtpDispatchError(transientError)))

        const job = makeJob()
        const thrownError = await processor(job).catch((e: unknown) => e)
        expect(thrownError).toBeInstanceOf(SmtpDispatchError)
        expect(thrownError).not.toBeInstanceOf(UnrecoverableError)
      })

      it('lote misto (1 transitório 421 e 1 permanente 550): lança SmtpDispatchError', async () => {
        const permanentError = Object.assign(new Error('550 User unknown'), { responseCode: 550 })
        const transientError = Object.assign(new Error('421 Service unavailable'), { responseCode: 421 })

        mockSendEmailExecute
          .mockResolvedValueOnce(err(new SmtpDispatchError(transientError)))
          .mockResolvedValueOnce(err(new SmtpDispatchError(permanentError)))

        const job = makeJob()
        const thrownError = await processor(job).catch((e: unknown) => e)
        expect(thrownError).toBeInstanceOf(SmtpDispatchError)
        expect(thrownError).not.toBeInstanceOf(UnrecoverableError)
      })

      it('erro permanente onde a causa não é instância de Error: converte via String()', async () => {
        const plainObjectError = { responseCode: 550, response: '550 User unknown', toString: () => 'Plain 550 error' }
        mockSendEmailExecute.mockResolvedValueOnce(err(plainObjectError))

        const job = makeJob({ emails: [emailUser] })
        const thrownError = await processor(job).catch((e: unknown) => e)
        expect(thrownError).toBeInstanceOf(UnrecoverableError)
        expect((thrownError as Error).message).toBe('Plain 550 error')
      })

      it('falha parcial com promise rejeitada no execute: persiste apenas os destinatários falhos e relança o erro rejeitado', async () => {
        const networkError = new InfraTestError()
        mockSendEmailExecute.mockResolvedValueOnce(ok({})).mockRejectedValueOnce(networkError)

        const job = makeJob()
        await expect(processor(job)).rejects.toBe(networkError)

        expect(repository.updatePendingRecipients).toHaveBeenCalledWith(PUBLIC_ID, [emailStaff.to])
        expect(job.updateData).toHaveBeenCalledWith({ ...job.data, emails: [emailStaff] })
      })
    })

    describe('dual-channel, idempotência por destinatário, supressão, cota e versionamento', () => {
      function makeVersionedRepository() {
        return {
          ...makeRepository(),
          deleteByVersion: vi.fn().mockResolvedValue(ok(true)),
          markTerminalFailed: vi.fn().mockResolvedValue(ok(true)),
          revertSendingToPending: vi.fn().mockResolvedValue(ok(true)),
          updateRecipientProgress: vi.fn().mockResolvedValue(ok(true)),
        }
      }

      function makeChannelControl() {
        return {
          getChannelState: vi.fn().mockResolvedValue(
            ok({
              channel: 'brevo',
              paused: false,
              pausedUntil: null,
              pauseReason: null,
              consecutiveFailures: 0,
            }),
          ),
          pauseChannel: vi.fn().mockResolvedValue(ok(undefined)),
          recordSuccess: vi.fn().mockResolvedValue(ok(undefined)),
        }
      }

      function makeSuppressionRepo() {
        return {
          isSuppressed: vi.fn().mockResolvedValue(ok(false)),
          upsertSuppression: vi.fn().mockResolvedValue(ok(undefined)),
        }
      }

      it('grava idempotência por destinatário e chama recordSuccess quando recipientKey está definido', async () => {
        const versionedRepo = makeVersionedRepository()
        const channelControl = makeChannelControl()
        const dualProcessor = createMailJobProcessor(
          versionedRepo as unknown as IOutboxRepository,
          channelControl as unknown as IMailChannelControlRepository,
        )
        const userWithKey = { ...emailUser, recipientKey: 'user', channel: 'brevo' as const }
        const staffWithKey = { ...emailStaff, recipientKey: 'staff', channel: 'cloudflare-worker' as const }

        await dualProcessor(makeJob({ emails: [userWithKey, staffWithKey], dispatchVersion: 2 }))

        expect(mockRedisGet).toHaveBeenCalledWith(`${IDEMPOTENCY_KEY}:user`)
        expect(mockRedisGet).toHaveBeenCalledWith(`${IDEMPOTENCY_KEY}:staff`)
        expect(mockRedisSet).toHaveBeenCalledWith(
          `${IDEMPOTENCY_KEY}:user`,
          'completed',
          'EX',
          WORKER_CONSTANTS.IDEMPOTENCY_TTL.COMPLETED_SECONDS,
        )
        expect(mockRedisSet).toHaveBeenCalledWith(
          `${IDEMPOTENCY_KEY}:staff`,
          'completed',
          'EX',
          WORKER_CONSTANTS.IDEMPOTENCY_TTL.COMPLETED_SECONDS,
        )
        expect(channelControl.recordSuccess).toHaveBeenCalledWith('brevo')
        expect(channelControl.recordSuccess).toHaveBeenCalledWith('cloudflare-worker')
        expect(versionedRepo.deleteByVersion).toHaveBeenCalledWith(PUBLIC_ID, 2)
      })

      it('pula destinatário já completado no Redis sem reenviar e conta apenas enviados em emails_sent', async () => {
        const versionedRepo = makeVersionedRepository()
        const dualProcessor = createMailJobProcessor(versionedRepo as unknown as IOutboxRepository)
        const userWithKey = { ...emailUser, recipientKey: 'user', channel: 'brevo' as const }
        const staffWithKey = { ...emailStaff, recipientKey: 'staff', channel: 'cloudflare-worker' as const }

        mockRedisGet.mockImplementation((key: string) =>
          Promise.resolve(key === `${IDEMPOTENCY_KEY}:user` ? 'completed' : ''),
        )

        await dualProcessor(makeJob({ emails: [userWithKey, staffWithKey], dispatchVersion: 2 }))

        expect(mockSendEmailExecute).toHaveBeenCalledTimes(1)
        expect(mockSendEmailExecute).toHaveBeenCalledWith(staffWithKey)
        expect(mockSentInc).toHaveBeenCalledWith(1)
      })

      it('não pula destinatário sem recipientKey mesmo que redis.get retorne completed', async () => {
        mockRedisGet.mockResolvedValue('completed')

        await processor(makeJob({ emails: [emailUser] }))

        expect(mockSendEmailExecute).toHaveBeenCalledTimes(1)
        expect(mockSentInc).toHaveBeenCalledWith(1)
      })

      it('pula destinatário suprimido no canal brevo, registra métrica suppressed e falha permanentemente sem chamar Brevo', async () => {
        const versionedRepo = makeVersionedRepository()
        const suppressionRepo = makeSuppressionRepo()
        suppressionRepo.isSuppressed.mockResolvedValueOnce(ok(true))

        const dualProcessor = createMailJobProcessor(
          versionedRepo as unknown as IOutboxRepository,
          undefined,
          suppressionRepo as unknown as IEmailSuppressionRepository,
        )
        const userWithKey = { ...emailUser, recipientKey: 'user', channel: 'brevo' as const }

        const error = await dualProcessor(makeJob({ emails: [userWithKey], dispatchVersion: 3 })).catch(
          (e: unknown) => e,
        )

        expect(error).toBeInstanceOf(UnrecoverableError)
        expect((error as Error).message).toBe(`Suppressed recipient skipped before Brevo call: ${emailUser.to}`)
        expect(mockSendEmailExecute).not.toHaveBeenCalled()
        expect(mockSkippedInc).toHaveBeenCalledWith({ reason: 'suppressed' })
        expect(mockPermanentRejectionsInc).toHaveBeenCalledWith(1)
        expect(versionedRepo.markTerminalFailed).toHaveBeenCalledWith({
          publicId: PUBLIC_ID,
          expectedVersion: 3,
          fromStatus: IOutboxEventStatus.SENDING,
          lastErrorCode: OUTBOX_ERROR_CODES.PROVIDER_PERMANENT,
          permanentRecipientKeys: ['user'],
          pendingRecipients: [],
        })
      })

      it('não consulta supressão para canal cloudflare-worker e envia quando supressão retorna ok(false) ou err', async () => {
        const versionedRepo = makeVersionedRepository()
        const suppressionRepo = makeSuppressionRepo()
        suppressionRepo.isSuppressed.mockResolvedValueOnce(ok(false)).mockResolvedValueOnce(err(new InfraTestError()))

        const dualProcessor = createMailJobProcessor(
          versionedRepo as unknown as IOutboxRepository,
          undefined,
          suppressionRepo as unknown as IEmailSuppressionRepository,
        )

        const cfEmail = { ...emailStaff, recipientKey: 'staff', channel: 'cloudflare-worker' as const }
        const brevoOk = { ...emailUser, recipientKey: 'u1', channel: 'brevo' as const }
        const brevoErr = { ...emailUser, to: 'u2@test.com', recipientKey: 'u2', channel: 'brevo' as const }

        await dualProcessor(makeJob({ emails: [cfEmail, brevoOk, brevoErr], dispatchVersion: 1 }))

        expect(suppressionRepo.isSuppressed).toHaveBeenCalledTimes(2)
        expect(suppressionRepo.isSuppressed).not.toHaveBeenCalledWith(cfEmail.to)
        expect(mockSendEmailExecute).toHaveBeenCalledTimes(3)
      })

      it('adia lote quando canal já está pausado no channelControl sem chamar provedor nem deletar outbox', async () => {
        const versionedRepo = makeVersionedRepository()
        const channelControl = makeChannelControl()
        const pausedUntil = new Date('2026-12-30T15:00:00.000Z')
        channelControl.getChannelState.mockResolvedValueOnce(
          ok({
            channel: 'brevo',
            paused: true,
            pausedUntil,
            pauseReason: 'BREVO_QUOTA_EXCEEDED',
            consecutiveFailures: 1,
          }),
        )

        const dualProcessor = createMailJobProcessor(
          versionedRepo as unknown as IOutboxRepository,
          channelControl as unknown as IMailChannelControlRepository,
        )
        const userWithKey = { ...emailUser, recipientKey: 'user', channel: 'brevo' as const }

        await expect(dualProcessor(makeJob({ emails: [userWithKey], dispatchVersion: 4 }))).resolves.toBeUndefined()

        expect(mockSendEmailExecute).not.toHaveBeenCalled()
        expect(mockRedisDel).toHaveBeenCalledWith(IDEMPOTENCY_KEY)
        expect(mockRedisSet).toHaveBeenCalledTimes(1)
        expect(versionedRepo.deleteByVersion).not.toHaveBeenCalled()
        expect(versionedRepo.delete).not.toHaveBeenCalled()

        const revertArg = versionedRepo.revertSendingToPending.mock.calls[0][0] as Record<string, unknown>
        expect(revertArg).toEqual({
          publicId: PUBLIC_ID,
          dispatchVersion: 4,
          expectedVersion: 4,
          nextAttemptAt: pausedUntil,
          lastErrorCode: OUTBOX_ERROR_CODES.BREVO_QUOTA_EXCEEDED,
          decrementAttempt: true,
          pendingRecipients: ['user'],
        })
        expect('permanentRecipientKeys' in revertArg).toBe(false)
      })

      it('prossegue envio quando getChannelState retorna erro, paused=false com pausedUntil, ou paused=true com pausedUntil=null', async () => {
        const versionedRepo = makeVersionedRepository()
        const channelControl = makeChannelControl()
        const future = new Date('2026-12-30T15:00:00.000Z')
        channelControl.getChannelState
          .mockResolvedValueOnce(err(new InfraTestError()))
          .mockResolvedValueOnce(
            ok({ channel: 'brevo', paused: false, pausedUntil: future, pauseReason: null, consecutiveFailures: 0 }),
          )
          .mockResolvedValueOnce(
            ok({ channel: 'brevo', paused: true, pausedUntil: null, pauseReason: 'X', consecutiveFailures: 1 }),
          )

        const dualProcessor = createMailJobProcessor(
          versionedRepo as unknown as IOutboxRepository,
          channelControl as unknown as IMailChannelControlRepository,
        )

        const e1 = { ...emailUser, recipientKey: 'u1', channel: 'brevo' as const }
        const e2 = { ...emailUser, recipientKey: 'u2', channel: 'brevo' as const }
        const e3 = { ...emailUser, recipientKey: 'u3', channel: 'brevo' as const }

        await dualProcessor(makeJob({ emails: [e1, e2, e3], dispatchVersion: 1 }))

        expect(mockSendEmailExecute).toHaveBeenCalledTimes(3)
      })

      it('erro de cota durante envio pausa canal, adia lote com permanentRecipientKeys quando há falha permanente junto, e não pausa em erro comum', async () => {
        const versionedRepo = makeVersionedRepository()
        const channelControl = makeChannelControl()
        const dualProcessor = createMailJobProcessor(
          versionedRepo as unknown as IOutboxRepository,
          channelControl as unknown as IMailChannelControlRepository,
        )

        const quotaErr = Object.assign(new Error('402 credits'), { isQuotaExceeded: true, retryAfterMs: 60_000 })
        const permErr = Object.assign(new Error('550 invalid'), { responseCode: 550 })

        mockSendEmailExecute.mockImplementation((mail: { recipientKey?: string }) =>
          Promise.resolve(mail.recipientKey === 'user' ? err(quotaErr) : err(permErr)),
        )

        const userWithKey = { ...emailUser, recipientKey: 'user', channel: 'brevo' as const }
        const otherWithKey = { ...emailStaff, recipientKey: 'other', channel: 'brevo' as const }

        await expect(
          dualProcessor(makeJob({ emails: [userWithKey, otherWithKey], dispatchVersion: 5 })),
        ).resolves.toBeUndefined()

        expect(channelControl.pauseChannel).toHaveBeenCalledWith(
          'brevo',
          expect.any(Date),
          OUTBOX_ERROR_CODES.BREVO_QUOTA_EXCEEDED,
        )
        expect(versionedRepo.revertSendingToPending).toHaveBeenCalledWith(
          expect.objectContaining({
            publicId: PUBLIC_ID,
            expectedVersion: 5,
            pendingRecipients: ['user'],
            permanentRecipientKeys: ['other'],
            decrementAttempt: true,
            lastErrorCode: OUTBOX_ERROR_CODES.BREVO_QUOTA_EXCEEDED,
          }),
        )
        expect(versionedRepo.deleteByVersion).not.toHaveBeenCalled()
      })

      it('erro de cota sem channelControl adia sem erro; se revert falhar, relança erro do repositório', async () => {
        const versionedRepo = makeVersionedRepository()
        const dualProcessor = createMailJobProcessor(versionedRepo as unknown as IOutboxRepository)
        const quotaErr = Object.assign(new Error('402 credits'), { isQuotaExceeded: true, retryAfterMs: 60_000 })

        mockSendEmailExecute.mockResolvedValueOnce(err(quotaErr))
        const userWithKey = { ...emailUser, recipientKey: 'user', channel: 'brevo' as const }

        await expect(dualProcessor(makeJob({ emails: [userWithKey], dispatchVersion: 1 }))).resolves.toBeUndefined()

        const revertDbErr = new InfraTestError()
        mockSendEmailExecute.mockResolvedValueOnce(err(quotaErr))
        versionedRepo.revertSendingToPending.mockResolvedValueOnce(err(revertDbErr))

        await expect(dualProcessor(makeJob({ emails: [userWithKey], dispatchVersion: 1 }))).rejects.toBe(revertDbErr)
      })

      it('erro transitório não chama pauseChannel; mistura de quota_paused + transient não adia e relança erro transitório', async () => {
        const versionedRepo = makeVersionedRepository()
        const channelControl = makeChannelControl()
        const dualProcessor = createMailJobProcessor(
          versionedRepo as unknown as IOutboxRepository,
          channelControl as unknown as IMailChannelControlRepository,
        )

        const quotaErr = Object.assign(new Error('402 credits'), { isQuotaExceeded: true, retryAfterMs: 60_000 })
        const transientErr = new SmtpDispatchError(new Error('503 temp'))

        mockSendEmailExecute.mockImplementation((mail: { recipientKey?: string }) =>
          Promise.resolve(mail.recipientKey === 'u1' ? err(quotaErr) : err(transientErr)),
        )

        const u1 = { ...emailUser, recipientKey: 'u1', channel: 'brevo' as const }
        const s1 = { ...emailStaff, recipientKey: 's1', channel: 'cloudflare-worker' as const }

        await expect(dualProcessor(makeJob({ emails: [u1, s1], dispatchVersion: 2 }))).rejects.toBe(transientErr)

        expect(channelControl.pauseChannel).toHaveBeenCalledTimes(1)
        expect(channelControl.pauseChannel).toHaveBeenCalledWith(
          'brevo',
          expect.any(Date),
          OUTBOX_ERROR_CODES.BREVO_QUOTA_EXCEEDED,
        )
        expect(versionedRepo.revertSendingToPending).not.toHaveBeenCalled()
      })

      it('falha parcial com dispatchVersion usa updateRecipientProgress (com e sem permanentRecipientKeys) e trata erro de persistência', async () => {
        const versionedRepo = makeVersionedRepository()
        const dualProcessor = createMailJobProcessor(versionedRepo as unknown as IOutboxRepository)

        const permErr = Object.assign(new Error('550 user unknown'), { responseCode: 550 })
        const transientErr = new SmtpDispatchError(new Error('421 temp'))
        const u1 = { ...emailUser, recipientKey: 'user', channel: 'brevo' as const }
        const s1 = { ...emailStaff, recipientKey: 'staff', channel: 'cloudflare-worker' as const }

        // 1 permanent + 1 transient (0 succeeded) -> MUST persist selective retry and log failureCount = 2
        mockSendEmailExecute.mockImplementation((mail: { recipientKey?: string }) =>
          Promise.resolve(mail.recipientKey === 'user' ? err(permErr) : err(transientErr)),
        )
        const jobMixed = makeJob({ emails: [u1, s1], dispatchVersion: 7 })
        await expect(dualProcessor(jobMixed)).rejects.toBe(transientErr)

        expect(logger.warn).toHaveBeenCalledWith(
          { successCount: 0, failureCount: 2 },
          WORKER_LOGS.PARTIAL_BATCH_FAILURE,
        )
        expect(versionedRepo.updateRecipientProgress).toHaveBeenCalledWith({
          publicId: PUBLIC_ID,
          expectedVersion: 7,
          pendingRecipients: ['staff'],
          permanentRecipientKeys: ['user'],
        })
        expect(versionedRepo.updatePendingRecipients).not.toHaveBeenCalled()
        expect(jobMixed.updateData).toHaveBeenCalledWith({ ...jobMixed.data, emails: [s1] })

        // 1 succeeded + 1 transient -> updateRecipientProgress WITHOUT permanentRecipientKeys
        mockSendEmailExecute.mockImplementation((mail: { recipientKey?: string }) =>
          Promise.resolve(mail.recipientKey === 'user' ? ok({}) : err(transientErr)),
        )
        const jobSucceededAndTransient = makeJob({ emails: [u1, s1], dispatchVersion: 8 })
        await expect(dualProcessor(jobSucceededAndTransient)).rejects.toBe(transientErr)

        const secondCallArg = versionedRepo.updateRecipientProgress.mock.calls[1][0] as Record<string, unknown>
        expect(secondCallArg).toEqual({
          publicId: PUBLIC_ID,
          expectedVersion: 8,
          pendingRecipients: ['staff'],
        })
        expect('permanentRecipientKeys' in secondCallArg).toBe(false)
        expect(jobSucceededAndTransient.updateData).toHaveBeenCalledWith({
          ...jobSucceededAndTransient.data,
          emails: [s1],
        })

        // updateRecipientProgress returning err -> logs error and skips job.updateData
        versionedRepo.updateRecipientProgress.mockResolvedValueOnce(err(new InfraTestError()))
        const jobSaveFail = makeJob({ emails: [u1, s1], dispatchVersion: 9 })
        await expect(dualProcessor(jobSaveFail)).rejects.toBe(transientErr)

        expect(logger.error).toHaveBeenCalledWith({ publicId: PUBLIC_ID }, WORKER_LOGS.PENDING_RECIPIENTS_UPDATE_FAILED)
        expect(jobSaveFail.updateData).not.toHaveBeenCalled()

        // dispatchVersion undefined even when updateRecipientProgress exists -> falls back to updatePendingRecipients
        const jobNoVersion = makeJob({ emails: [u1, s1] })
        await expect(dualProcessor(jobNoVersion)).rejects.toBe(transientErr)

        expect(versionedRepo.updatePendingRecipients).toHaveBeenCalledWith(PUBLIC_ID, ['staff'])
      })
    })
  })

  describe('fase de limpeza do outbox (regressão do envio duplicado)', () => {
    it('delete falha APÓS completed gravado: relança o erro e NUNCA apaga a chave de idempotência', async () => {
      const infraError = new InfraTestError()
      repository.delete.mockResolvedValueOnce(err(infraError))

      await expect(processor(makeJob())).rejects.toBe(infraError)

      expect(mockSendEmailExecute).toHaveBeenCalledTimes(2)
      expect(mockRedisSet).toHaveBeenNthCalledWith(
        2,
        IDEMPOTENCY_KEY,
        'completed',
        'EX',
        WORKER_CONSTANTS.IDEMPOTENCY_TTL.COMPLETED_SECONDS,
      )
      expect(mockRedisDel).not.toHaveBeenCalled()
    })

    it('retry após falha do delete: cai no branch completed e não reenvia nenhum e-mail (fim-a-fim sem duplicata)', async () => {
      // 1ª execução: envia, grava completed, delete falha
      repository.delete.mockResolvedValueOnce(err(new InfraTestError()))
      await expect(processor(makeJob())).rejects.toBeInstanceOf(InfraTestError)
      expect(mockSendEmailExecute).toHaveBeenCalledTimes(2)

      // 2ª execução (retry do BullMQ): chave persiste como completed
      mockRedisSet.mockResolvedValueOnce(null)
      mockRedisGet.mockResolvedValueOnce('completed')

      await processor(makeJob())

      expect(mockSendEmailExecute).toHaveBeenCalledTimes(2) // nenhuma chamada nova
      expect(repository.delete).toHaveBeenCalledTimes(2)
    })

    it('delete idempotente (linha já removida vira ok no repositório): job completa sem erro', async () => {
      repository.delete.mockResolvedValueOnce(ok(undefined))

      await expect(processor(makeJob())).resolves.toBeUndefined()
    })
  })

  describe('quando métricas são nulas (registry desabilitado)', () => {
    beforeEach(() => {
      metricsState.enabled = false
      mockSendEmailExecute.mockResolvedValue(ok({}))
    })

    afterEach(() => {
      metricsState.enabled = true
    })

    it('processa envio com sucesso sem lançar erro quando métricas são null', async () => {
      await expect(processor(makeJob())).resolves.toBeUndefined()
    })

    it('processa job expirado sem lançar erro quando métricas são null', async () => {
      const expiresAt = new Date(Date.now() - 1000).toISOString()
      await expect(processor(makeJob({ expiresAt }))).resolves.toBeUndefined()
    })

    it('processa job já em processing sem lançar erro de métricas', async () => {
      mockRedisSet.mockResolvedValueOnce(null)
      mockRedisGet.mockResolvedValueOnce('processing')
      await expect(processor(makeJob())).rejects.toBeInstanceOf(JobAlreadyProcessingError)
    })

    it('processa job já enviado (completed) sem lançar erro de métricas', async () => {
      mockRedisSet.mockResolvedValueOnce(null)
      mockRedisGet.mockResolvedValueOnce('completed')
      await expect(processor(makeJob())).resolves.toBeUndefined()
    })

    it('processa falha com erro transitório sem lançar erro de métricas', async () => {
      mockSendEmailExecute.mockResolvedValueOnce(err(new SmtpDispatchError(new Error('transient'))))
      await expect(processor(makeJob({ emails: [emailUser] }))).rejects.toBeInstanceOf(SmtpDispatchError)
    })

    it('processa falha com erro permanente sem lançar erro de métricas', async () => {
      const permanentError = Object.assign(new Error('550 User unknown'), { responseCode: 550 })
      mockSendEmailExecute.mockResolvedValueOnce(err(new SmtpDispatchError(permanentError)))
      await expect(processor(makeJob({ emails: [emailUser] }))).rejects.toThrow(UnrecoverableError)
    })
  })
})

describe('createJobFailureHandler', () => {
  let repository: ReturnType<typeof makeRepository>
  let handleJobFailure: (job: Job<IOutboxDispatchData> | undefined, err: Error) => Promise<void>

  beforeEach(() => {
    vi.clearAllMocks()
    repository = makeRepository()
    handleJobFailure = createJobFailureHandler(repository as unknown as IOutboxRepository)
  })

  it('falha não-definitiva: apenas loga, sem reverter o outbox, sem capturar no Sentry', async () => {
    const smtpError = new Error('smtp caiu')
    await handleJobFailure(makeJob({ attemptsMade: 1 }), smtpError)

    expect(repository.updateStatus).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith({ jobId: 'job-1', err: 'smtp caiu' }, WORKER_LOGS.GENERIC_WORKER_FAILURE)
    expect(mockCaptureError).not.toHaveBeenCalled()
  })

  it('falha definitiva (attemptsMade == attempts): reverte o evento para PENDING e captura no Sentry', async () => {
    const smtpError = new Error('smtp caiu')
    await handleJobFailure(makeJob({ attemptsMade: 3 }), smtpError)

    expect(repository.updateStatus).toHaveBeenCalledWith(PUBLIC_ID, IOutboxEventStatus.PENDING)
    expect(logger.warn).toHaveBeenCalledWith(
      { jobId: 'job-1', publicId: PUBLIC_ID },
      WORKER_LOGS.OUTBOX_REVERTED_AFTER_FINAL_FAILURE,
    )
    expect(mockCaptureError).toHaveBeenCalledWith(smtpError, { jobId: 'job-1', publicId: PUBLIC_ID })
  })

  it('opts.attempts ausente: finalidade calculada contra o padrão 1 (reverte na primeira falha)', async () => {
    await handleJobFailure(makeJob({ attemptsMade: 1, attempts: undefined }), new Error('smtp caiu'))

    expect(repository.updateStatus).toHaveBeenCalledWith(PUBLIC_ID, IOutboxEventStatus.PENDING)
  })

  it('job undefined (evento failed sem job): não lança e não reverte', async () => {
    await expect(handleJobFailure(undefined, new Error('qualquer'))).resolves.toBeUndefined()

    expect(repository.updateStatus).not.toHaveBeenCalled()
    expect(mockCaptureError).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith({ jobId: undefined, err: 'qualquer' }, WORKER_LOGS.GENERIC_WORKER_FAILURE)
  })

  it('job.data sem publicId: não reverte e não lança', async () => {
    const job = {
      id: 'job-1',
      data: {},
      attemptsMade: 3,
      opts: { attempts: 3 },
    } as unknown as Job<IOutboxDispatchData>

    await expect(handleJobFailure(job, new Error('smtp caiu'))).resolves.toBeUndefined()

    expect(repository.updateStatus).not.toHaveBeenCalled()
  })

  it('Missing lock (glitch transitório): warn, nenhuma reversão, sem captura no Sentry', async () => {
    await handleJobFailure(makeJob({ attemptsMade: 3 }), new Error('Missing lock for job job-1'))

    expect(logger.warn).toHaveBeenCalledWith({ jobId: 'job-1' }, WORKER_LOGS.BULLMQ_NETWORK_GLITCH)
    expect(repository.updateStatus).not.toHaveBeenCalled()
    expect(mockCaptureError).not.toHaveBeenCalled()
  })

  it('job stalled transitório: warn e nenhuma reversão', async () => {
    await handleJobFailure(makeJob({ attemptsMade: 1 }), new Error('job stalled'))

    expect(logger.warn).toHaveBeenCalledWith({ jobId: 'job-1' }, WORKER_LOGS.BULLMQ_NETWORK_GLITCH)
    expect(repository.updateStatus).not.toHaveBeenCalled()
  })

  it('job stalled more than allowable limit: tratado como definitivo e reverte para PENDING', async () => {
    await handleJobFailure(makeJob({ attemptsMade: 1 }), new Error('job stalled more than allowable limit'))

    expect(repository.updateStatus).toHaveBeenCalledWith(PUBLIC_ID, IOutboxEventStatus.PENDING)
  })

  it('reversão retorna err (linha possivelmente já deletada): loga em warn sem lançar e captura no Sentry', async () => {
    const revertError = new InfraTestError()
    repository.updateStatus.mockResolvedValueOnce(err(revertError))

    await expect(handleJobFailure(makeJob({ attemptsMade: 3 }), new Error('smtp caiu'))).resolves.toBeUndefined()

    expect(logger.warn).toHaveBeenCalledWith(
      { jobId: 'job-1', publicId: PUBLIC_ID, error: revertError },
      WORKER_LOGS.OUTBOX_REVERT_AFTER_FINAL_FAILURE_ERROR,
    )
    expect(mockCaptureError).toHaveBeenCalledWith(revertError, { jobId: 'job-1', publicId: PUBLIC_ID })
  })

  it('exceção inesperada dentro do handler é engolida, logada e capturada no Sentry (nunca vira unhandledRejection)', async () => {
    const handlerThrown = new Error('estouro inesperado')
    repository.updateStatus.mockRejectedValueOnce(handlerThrown)

    await expect(handleJobFailure(makeJob({ attemptsMade: 3 }), new Error('smtp caiu'))).resolves.toBeUndefined()

    expect(logger.error).toHaveBeenCalledWith({ jobId: 'job-1', err: handlerThrown }, WORKER_LOGS.FAILURE_HANDLER_ERROR)
    expect(mockCaptureError).toHaveBeenCalledWith(handlerThrown, { jobId: 'job-1' })
  })

  it('erro com formato de infraestrutura (body + statusCode): usa o log de infra e ainda reverte quando definitivo', async () => {
    const infraShaped = Object.assign(new Error('falha de infra'), {
      body: { code: 'INFRA_CODE' },
      statusCode: 500,
      cause: 'root',
    })

    await handleJobFailure(makeJob({ attemptsMade: 3 }), infraShaped)

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'INFRA_CODE' }),
      expect.stringContaining('Falha de Infraestrutura'),
    )
    expect(repository.updateStatus).toHaveBeenCalledWith(PUBLIC_ID, IOutboxEventStatus.PENDING)
    expect(mockCaptureError).toHaveBeenCalledWith(infraShaped, { jobId: 'job-1', publicId: PUBLIC_ID })
  })

  it('erro com formato de infraestrutura quando job é undefined: loga com jobId undefined sem lançar TypeError', async () => {
    const infraShaped = Object.assign(new Error('falha de infra'), {
      body: { code: 'INFRA_CODE' },
      statusCode: 500,
      cause: 'root',
    })

    await expect(handleJobFailure(undefined, infraShaped)).resolves.toBeUndefined()

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: undefined, code: 'INFRA_CODE' }),
      expect.stringContaining('Falha de Infraestrutura'),
    )
  })

  it('UnrecoverableError é tratado como definitivo mesmo com tentativas restantes (marca FAILED e captura Sentry)', async () => {
    const unrecoverable = new UnrecoverableError('550 Recipient address rejected')

    await handleJobFailure(makeJob({ attemptsMade: 1, attempts: 3 }), unrecoverable)

    expect(repository.updateStatus).toHaveBeenCalledWith(PUBLIC_ID, IOutboxEventStatus.FAILED)
    expect(mockCaptureError).toHaveBeenCalledWith(unrecoverable, { jobId: 'job-1', publicId: PUBLIC_ID })
  })

  it('trata erro duck-typed com name === UnrecoverableError como definitivo (marca FAILED)', async () => {
    const duckTyped = Object.assign(new Error('fatal error'), { name: 'UnrecoverableError' })
    await handleJobFailure(makeJob({ attemptsMade: 1 }), duckTyped)

    expect(repository.updateStatus).toHaveBeenCalledWith(PUBLIC_ID, IOutboxEventStatus.FAILED)
    expect(mockCaptureError).toHaveBeenCalledWith(duckTyped, { jobId: 'job-1', publicId: PUBLIC_ID })
  })

  it('erro com apenas statusCode ou apenas body: usa log genérico e jobId', async () => {
    const errorOnlyStatus = Object.assign(new Error('status only'), { statusCode: 500 })
    await handleJobFailure(makeJob({ attemptsMade: 1 }), errorOnlyStatus)

    expect(logger.error).toHaveBeenCalledWith(
      { jobId: 'job-1', err: 'status only' },
      WORKER_LOGS.GENERIC_WORKER_FAILURE,
    )

    const errorOnlyBody = Object.assign(new Error('body only'), { body: {} })
    await handleJobFailure(makeJob({ attemptsMade: 1 }), errorOnlyBody)

    expect(logger.error).toHaveBeenCalledWith({ jobId: 'job-1', err: 'body only' }, WORKER_LOGS.GENERIC_WORKER_FAILURE)
  })

  it('falha definitiva loga warn com jobId e publicId corretos', async () => {
    await handleJobFailure(makeJob({ attemptsMade: 3 }), new Error('smtp caiu'))

    expect(logger.warn).toHaveBeenCalledWith(
      { jobId: 'job-1', publicId: PUBLIC_ID },
      WORKER_LOGS.OUTBOX_REVERTED_AFTER_FINAL_FAILURE,
    )
  })

  it('UnrecoverableError sem publicId não chama markTerminalFailed nem updateStatus', async () => {
    const versionedRepo = {
      ...makeRepository(),
      markTerminalFailed: vi.fn().mockResolvedValue(ok(true)),
    }
    const handler = createJobFailureHandler(versionedRepo as unknown as IOutboxRepository)
    const jobWithoutPublicId = {
      id: 'job-1',
      data: {},
      attemptsMade: 1,
      opts: { attempts: 3 },
    } as unknown as Job<IOutboxDispatchData>

    await handler(jobWithoutPublicId, new UnrecoverableError('permanent'))

    expect(versionedRepo.markTerminalFailed).not.toHaveBeenCalled()
    expect(versionedRepo.updateStatus).not.toHaveBeenCalled()
  })

  it('marca terminal TRANSIENT_EXHAUSTED ao atingir MAX_DISPATCH_ATTEMPTS e agenda nextAttemptAt abaixo do limite', async () => {
    const versionedRepo = {
      ...makeRepository(),
      markTerminalFailed: vi.fn().mockResolvedValue(ok(true)),
      revertSendingToPending: vi.fn().mockResolvedValue(ok(true)),
    }
    const handler = createJobFailureHandler(versionedRepo as unknown as IOutboxRepository)
    const maxAttempts = OUTBOX_CONSTANTS.THRESHOLDS.MAX_DISPATCH_ATTEMPTS

    // Below threshold (MAX - 1): reverts to PENDING with computed Date nextAttemptAt
    await handler(makeJob({ attemptsMade: 3, dispatchVersion: 2, attemptNumber: maxAttempts - 1 }), new Error('temp'))
    expect(versionedRepo.markTerminalFailed).not.toHaveBeenCalled()
    expect(versionedRepo.revertSendingToPending).toHaveBeenLastCalledWith({
      publicId: PUBLIC_ID,
      dispatchVersion: 2,
      expectedVersion: 2,
      nextAttemptAt: expect.any(Date),
      lastErrorCode: OUTBOX_ERROR_CODES.TRANSIENT_RETRY,
    })

    // Without attemptNumber: reverts to PENDING with nextAttemptAt = null
    await handler(makeJob({ attemptsMade: 3, dispatchVersion: 2 }), new Error('temp'))
    expect(versionedRepo.markTerminalFailed).not.toHaveBeenCalled()
    expect(versionedRepo.revertSendingToPending).toHaveBeenLastCalledWith({
      publicId: PUBLIC_ID,
      dispatchVersion: 2,
      expectedVersion: 2,
      nextAttemptAt: null,
      lastErrorCode: OUTBOX_ERROR_CODES.TRANSIENT_RETRY,
    })

    // At threshold (MAX): marks terminal FAILED with TRANSIENT_EXHAUSTED
    await handler(makeJob({ attemptsMade: 3, dispatchVersion: 3, attemptNumber: maxAttempts }), new Error('temp'))
    expect(versionedRepo.markTerminalFailed).toHaveBeenCalledWith({
      publicId: PUBLIC_ID,
      expectedVersion: 3,
      fromStatus: IOutboxEventStatus.SENDING,
      lastErrorCode: OUTBOX_ERROR_CODES.TRANSIENT_EXHAUSTED,
    })
  })
})

describe('startMailWorker', () => {
  it('instancia o Worker com queue mail, lockDuration, stalledInterval e rate limiter distribuído', () => {
    const repository = makeRepository()
    const worker = startMailWorker(repository as unknown as IOutboxRepository)

    expect(attachRedisLogger).toHaveBeenCalledWith(expect.anything(), 'MailWorker')
    expect(logWorkerErrors).toHaveBeenCalledWith(worker, 'MailWorker')
    expect(mockWorkerOn).toHaveBeenCalledWith('failed', expect.any(Function))
    expect(mockWorkerConstructor).toHaveBeenCalledWith(
      QUEUE.NAMES.MAIL,
      expect.any(Function),
      expect.objectContaining({
        concurrency: WORKER_CONSTANTS.MAIL.CONCURRENCY_LIMIT,
        lockDuration: WORKER_CONSTANTS.MAIL.LOCK_DURATION_MS,
        stalledInterval: WORKER_CONSTANTS.MAIL.STALLED_INTERVAL_MS,
        limiter: {
          max: 2,
          duration: 1000,
        },
      }),
    )

    const onFailedCall = mockWorkerOn.mock.calls.find((call) => call[0] === 'failed')
    expect(onFailedCall).toBeDefined()
    if (!onFailedCall) throw new Error('onFailedCall not found')
    const onFailedHandler = onFailedCall[1]
    onFailedHandler(makeJob({ attemptsMade: 1 }), new Error('worker failed'))
    expect(logger.error).toHaveBeenCalledWith(
      { jobId: 'job-1', err: 'worker failed' },
      WORKER_LOGS.GENERIC_WORKER_FAILURE,
    )
  })
})

describe('extractCandidates', () => {
  it('retorna array vazio para primitivos e null', () => {
    expect(extractCandidates(null)).toEqual([])
    expect(extractCandidates(undefined)).toEqual([])
    expect(extractCandidates('some string')).toEqual([])
    expect(extractCandidates(123)).toEqual([])
    expect(extractCandidates(true)).toEqual([])
  })

  it('retorna array com o próprio objeto e causas / originalErrors aninhados', () => {
    const root = { responseCode: 500, cause: { code: 'EENVELOPE' }, originalError: { response: '550' } }
    expect(extractCandidates(root)).toEqual([root, { code: 'EENVELOPE' }, { response: '550' }])
  })
})

describe('isUnrecoverable', () => {
  it('retorna true para instâncias de UnrecoverableError mesmo com name customizado', () => {
    class CustomUnrecoverable extends UnrecoverableError {
      constructor() {
        super('custom')
        this.name = 'CustomUnrecoverable'
      }
    }
    expect(isUnrecoverable(new CustomUnrecoverable())).toBe(true)
  })

  it('retorna false para valores que não são objetos ou são null/undefined', () => {
    expect(isUnrecoverable(null)).toBe(false)
    expect(isUnrecoverable(undefined)).toBe(false)
    expect(isUnrecoverable('UnrecoverableError')).toBe(false)
    expect(isUnrecoverable(123)).toBe(false)
    expect(isUnrecoverable(true)).toBe(false)
  })

  it('retorna true para objetos duck-typed com name === UnrecoverableError', () => {
    expect(isUnrecoverable({ name: 'UnrecoverableError' })).toBe(true)
  })

  it('retorna false para objetos com outro name ou sem name', () => {
    expect(isUnrecoverable({ name: 'OtherError' })).toBe(false)
    expect(isUnrecoverable({})).toBe(false)
    expect(isUnrecoverable(new Error('regular error'))).toBe(false)
  })
})

describe('isPermanentSmtpError', () => {
  it('retorna false para valores que não são objetos (primitivos, null, undefined)', () => {
    expect(isPermanentSmtpError(null)).toBe(false)
    expect(isPermanentSmtpError(undefined)).toBe(false)
    expect(isPermanentSmtpError('string error')).toBe(false)
    expect(isPermanentSmtpError(123)).toBe(false)
    expect(isPermanentSmtpError(true)).toBe(false)
  })

  it('avalia responseCode estritamente no intervalo 5xx [500, 600)', () => {
    expect(isPermanentSmtpError({ responseCode: 499 })).toBe(false)
    expect(isPermanentSmtpError({ responseCode: 500 })).toBe(true)
    expect(isPermanentSmtpError({ responseCode: 550 })).toBe(true)
    expect(isPermanentSmtpError({ responseCode: 599 })).toBe(true)
    expect(isPermanentSmtpError({ responseCode: 600 })).toBe(false)
    expect(isPermanentSmtpError({ responseCode: 601 })).toBe(false)
    expect(isPermanentSmtpError({ responseCode: '550' })).toBe(false)
    expect(isPermanentSmtpError({ responseCode: null })).toBe(false)
    expect(isPermanentSmtpError({ responseCode: NaN })).toBe(false)
  })

  it('avalia code === EENVELOPE', () => {
    expect(isPermanentSmtpError({ code: 'EENVELOPE' })).toBe(true)
    expect(isPermanentSmtpError({ code: 'ECONNRESET' })).toBe(false)
    expect(isPermanentSmtpError({ code: '' })).toBe(false)
    expect(isPermanentSmtpError({ code: undefined })).toBe(false)
  })

  it('avalia response text com regex ^5\\d\\d considerando trim', () => {
    expect(isPermanentSmtpError({ response: '550 5.1.1 User unknown' })).toBe(true)
    expect(isPermanentSmtpError({ response: '  550 Recipient rejected  ' })).toBe(true)
    expect(isPermanentSmtpError({ response: '500 Syntax error' })).toBe(true)
    expect(isPermanentSmtpError({ response: '599 Unknown' })).toBe(true)
    expect(isPermanentSmtpError({ response: '450 Mailbox busy' })).toBe(false)
    expect(isPermanentSmtpError({ response: '250 OK' })).toBe(false)
    expect(isPermanentSmtpError({ response: 'Response: 550 not at start' })).toBe(false)
    expect(isPermanentSmtpError({ response: '5a0 Invalid' })).toBe(false)
    expect(isPermanentSmtpError({ response: 550 })).toBe(false)
    expect(isPermanentSmtpError({ response: null })).toBe(false)
  })

  it('extrai candidatos de err.cause e err.originalError quando são objetos', () => {
    expect(isPermanentSmtpError({ cause: { responseCode: 550 } })).toBe(true)
    expect(isPermanentSmtpError({ cause: { code: 'EENVELOPE' } })).toBe(true)
    expect(isPermanentSmtpError({ cause: { response: '550 User unknown' } })).toBe(true)
    expect(isPermanentSmtpError({ originalError: { responseCode: 550 } })).toBe(true)
    expect(isPermanentSmtpError({ originalError: { code: 'EENVELOPE' } })).toBe(true)
    expect(isPermanentSmtpError({ cause: 'not an object' })).toBe(false)
    expect(isPermanentSmtpError({ originalError: null })).toBe(false)
    expect(isPermanentSmtpError({ cause: 123, originalError: false })).toBe(false)
  })

  it('retorna false quando o objeto não tem nenhum critério permanente', () => {
    expect(isPermanentSmtpError({})).toBe(false)
    expect(isPermanentSmtpError(new Error('generic error'))).toBe(false)
  })
})
