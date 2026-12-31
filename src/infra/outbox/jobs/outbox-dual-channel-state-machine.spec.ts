import { describe, it, expect, vi, beforeEach } from 'vitest'

const { mockRedisSet, mockRedisGet, mockRedisDel, mockSendEmailExecute } = vi.hoisted(() => ({
  mockRedisSet: vi.fn(),
  mockRedisGet: vi.fn(),
  mockRedisDel: vi.fn(),
  mockSendEmailExecute: vi.fn(),
}))

vi.mock('@infra/redis/clients/clients', () => ({
  getRedisCache: () => ({ set: mockRedisSet, get: mockRedisGet, del: mockRedisDel }),
  createWorkerConnection: () => ({}),
}))

vi.mock('@infra/mail/factories/make-send-email.service', () => ({
  makeSendEmailUseCase: () => ({ execute: mockSendEmailExecute }),
}))

vi.mock('@infra/sentry/capture', () => ({
  captureError: vi.fn(),
}))

vi.mock('@infra/logger', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: vi.fn() }
  logger.child.mockReturnValue(logger)
  return { logger }
})

import { UnrecoverableError, type Job } from 'bullmq'
import { InMemoryOutboxRepository } from '@infra/outbox/repositories/in-memory-outbox.repository'
import { IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { InMemoryMailChannelControlRepository } from '@infra/mail/repositories/in-memory-mail-channel-control.repository'
import { InMemoryEmailSuppressionRepository } from '@infra/mail/repositories/in-memory-email-suppression.repository'
import { FormSubmissionDispatchStrategy } from '@modules/forms/strategies/form-submission-dispatch.strategy'
import { PasswordResetDispatchStrategy } from '@modules/auth/strategies/password-reset-dispatch.strategy'
import { PASSWORD_RESET_CONSTANTS } from '@common/messages/constants/auth/password-reset'
import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'
import { createMailJobProcessor, createJobFailureHandler } from '@infra/mail/workers/mail-worker'
import { createPermanentMailError, type HttpMailDispatchError } from '@infra/mail/http-mail-helpers'
import { computeOutboxNextAttemptAt } from '@infra/outbox/policies/outbox-retry-policy'
import { isOk, ok, err } from '@common/utils/result'
import type { IOutboxDispatchData } from '@infra/outbox/interfaces/outbox-dispatch-data.interface'

describe('Phase 1 Seam 1B — Dual-Channel Outbox State Machine, Quota Isolation & 30m Reset', () => {
  let repo: InMemoryOutboxRepository
  let channelControl: InMemoryMailChannelControlRepository

  beforeEach(() => {
    vi.clearAllMocks()
    repo = new InMemoryOutboxRepository()
    channelControl = new InMemoryMailChannelControlRepository()
    mockRedisSet.mockResolvedValue('OK')
    mockRedisGet.mockResolvedValue(null)
    mockRedisDel.mockResolvedValue(1)
  })

  it('uses 5-minute STUCK_SENDING_MS, 30-minute password reset token, and explicit expiry timestamp in reset email', async () => {
    expect(OUTBOX_CONSTANTS.THRESHOLDS.STUCK_SENDING_MS).toBe(300_000)
    expect(PASSWORD_RESET_CONSTANTS.TOKEN_EXPIRES_IN_MINUTES).toBe(30)

    const expiresAt = new Date('2026-12-30T15:30:00.000Z')
    const strategy = new PasswordResetDispatchStrategy()
    const planResult = await strategy.buildDispatch({
      id: 1,
      publicId: 'evt-pwd-1',
      type: OUTBOX_EVENT_TYPES.PASSWORD_RESET_REQUESTED,
      status: IOutboxEventStatus.PENDING,
      attempts: 0,
      dispatchVersion: 0,
      occurredAt: new Date('2026-12-30T15:00:00.000Z'),
      sendingAt: undefined,
      expiresAt,
      pendingRecipients: [],
      payload: {
        userPublicId: 'u-1',
        name: 'Carla',
        email: 'carla@example.com',
        token: 'abc-token',
        tokenExpiresAt: expiresAt.toISOString(),
      },
    })

    expect(isOk(planResult)).toBe(true)
    if (!isOk(planResult)) return
    const [mail] = planResult.value.emails
    expect(mail.channel).toBe('brevo')
    expect(mail.recipientKey).toBe('user')
    expect(mail.html).toContain('30 minutos')
    expect(mail.html).toContain('12:30')
    expect(mail.message).toContain('30 minutos')
    expect(mail.message).toContain('12:30')
  })

  it('routes FormSubmission staff notifications to cloudflare-worker (0 Brevo credits) and user welcome to brevo', async () => {
    const strategy = new FormSubmissionDispatchStrategy('equipe@apologetia.com.br')
    const result = await strategy.buildDispatch({
      id: 1,
      publicId: '01a2c8e7-2914-724c-878b-f907d447e278',
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      status: IOutboxEventStatus.PENDING,
      attempts: 0,
      dispatchVersion: 0,
      occurredAt: new Date(),
      sendingAt: undefined,
      expiresAt: undefined,
      pendingRecipients: [],
      payload: {
        name: 'João',
        lastName: 'Silva',
        email: 'joao@example.com',
        decisaoPorCristo: true,
      },
    })

    expect(isOk(result)).toBe(true)
    if (!isOk(result)) return
    const [userMail, staffMail] = result.value.emails
    expect(userMail.channel).toBe('brevo')
    expect(userMail.recipientKey).toBe('user')
    expect(staffMail.channel).toBe('cloudflare-worker')
    expect(staffMail.recipientKey).toBe('staff')
  })

  it('permanent rejection marks FAILED + failedAt + lastErrorCode immediately and handleJobFailure NEVER reverts to PENDING', async () => {
    const created = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: { name: 'Ana', email: 'invalid@bad.test' },
    })
    if (!isOk(created)) throw new Error('setup')
    const { publicId } = created.value
    await repo.claim({ publicId, fromStatus: IOutboxEventStatus.PENDING, expectedVersion: 0 })

    const permanentErr = createPermanentMailError('Brevo HTTP 400: Invalid recipient')
    mockSendEmailExecute.mockResolvedValueOnce(err(permanentErr))

    const processor = createMailJobProcessor(repo, channelControl)
    const onFailed = createJobFailureHandler(repo)
    const job = {
      id: publicId,
      attemptsMade: 1,
      opts: { attempts: 3 },
      data: {
        publicId,
        dispatchVersion: 1,
        attemptNumber: 1,
        emails: [
          {
            to: 'invalid@bad.test',
            recipientKey: 'user',
            channel: 'brevo',
            subject: 'Boas-vindas',
            message: 'Oi',
            html: '<p>Oi</p>',
          },
        ],
      },
      updateData: vi.fn(),
    } as unknown as Job<IOutboxDispatchData>

    const thrown = await processor(job).catch((e: unknown) => e)
    expect(thrown).toBeInstanceOf(UnrecoverableError)

    await onFailed(job, thrown as Error)

    expect(repo.items[0].status).toBe(IOutboxEventStatus.FAILED)
    expect(repo.items[0].failedAt).toBeInstanceOf(Date)
    expect(repo.items[0].lastErrorCode).toBe('PROVIDER_PERMANENT')
    expect(repo.items[0].permanentRecipientKeys).toEqual(['user'])
  })

  it('Brevo HTTP 402 quota error STILL delivers staff via cloudflare-worker, pauses brevo channel, and reverts user WITHOUT consuming attempts', async () => {
    const created = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: { name: 'Pedro', email: 'pedro@example.com' },
    })
    if (!isOk(created)) throw new Error('setup')
    const { publicId } = created.value
    await repo.claim({ publicId, fromStatus: IOutboxEventStatus.PENDING, expectedVersion: 0 })
    expect(repo.items[0].attempts).toBe(1)

    const quotaErr = new Error('Brevo HTTP 402: Daily quota reached') as HttpMailDispatchError
    quotaErr.statusCode = 402
    quotaErr.isQuotaExceeded = true
    quotaErr.retryAfterMs = 3_600_000

    mockSendEmailExecute.mockImplementation(async (mail: { channel?: string }) => {
      if (mail.channel === 'cloudflare-worker') return ok(undefined)
      return err(quotaErr)
    })

    const processor = createMailJobProcessor(repo, channelControl)
    const job = {
      id: publicId,
      attemptsMade: 1,
      opts: { attempts: 3 },
      data: {
        publicId,
        dispatchVersion: 1,
        attemptNumber: 1,
        emails: [
          {
            to: 'pedro@example.com',
            recipientKey: 'user',
            channel: 'brevo',
            subject: 'Boas-vindas',
            message: 'Oi',
            html: '<p>Oi</p>',
          },
          {
            to: 'equipe@apologetia.com.br',
            recipientKey: 'staff',
            channel: 'cloudflare-worker',
            subject: '[Contato] Pedro — #123456',
            message: 'Staff',
            html: '<p>Staff</p>',
          },
        ],
      },
      updateData: vi.fn(),
    } as unknown as Job<IOutboxDispatchData>

    await processor(job)

    // Staff was delivered, user is deferred, brevo paused, cloudflare NOT paused, attempt restored to 0
    expect(mockSendEmailExecute).toHaveBeenCalledTimes(2)
    expect(repo.items[0].status).toBe(IOutboxEventStatus.PENDING)
    expect(repo.items[0].attempts).toBe(0)
    expect(repo.items[0].pendingRecipients).toEqual(['user'])
    expect(repo.items[0].nextAttemptAt).toBeInstanceOf(Date)
    expect(repo.items[0].lastErrorCode).toBe('BREVO_QUOTA_EXCEEDED')

    const brevoState = await channelControl.getChannelState('brevo')
    const cfState = await channelControl.getChannelState('cloudflare-worker')
    expect(isOk(brevoState) && brevoState.value.paused).toBe(true)
    expect(isOk(cfState) && cfState.value.paused).toBe(false)
  })

  it('skips suppressed Brevo recipients without calling Brevo while still delivering staff via cloudflare-worker', async () => {
    const suppression = new InMemoryEmailSuppressionRepository()
    await suppression.upsertSuppression('bounced@example.com', 'HARD_BOUNCE', 'msg-999')

    const created = await repo.create({
      status: IOutboxEventStatus.PENDING,
      type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
      payload: { name: 'Lucas', email: 'bounced@example.com' },
    })
    if (!isOk(created)) throw new Error('setup')
    const { publicId } = created.value
    await repo.claim({ publicId, fromStatus: IOutboxEventStatus.PENDING, expectedVersion: 0 })

    mockSendEmailExecute.mockResolvedValue(ok(undefined))
    const processor = createMailJobProcessor(repo, channelControl, suppression)
    const job = {
      id: publicId,
      attemptsMade: 1,
      opts: { attempts: 3 },
      data: {
        publicId,
        dispatchVersion: 1,
        attemptNumber: 1,
        emails: [
          {
            to: 'bounced@example.com',
            recipientKey: 'user',
            channel: 'brevo',
            subject: 'Boas-vindas',
            message: 'Oi',
            html: '<p>Oi</p>',
          },
          {
            to: 'equipe@apologetia.com.br',
            recipientKey: 'staff',
            channel: 'cloudflare-worker',
            subject: '[Contato] Lucas',
            message: 'Staff',
            html: '<p>Staff</p>',
          },
        ],
      },
      updateData: vi.fn(),
    } as unknown as Job<IOutboxDispatchData>

    await expect(processor(job)).rejects.toBeInstanceOf(UnrecoverableError)
    // Only staff was sent via cloudflare-worker; Brevo was NEVER called for the suppressed user
    expect(mockSendEmailExecute).toHaveBeenCalledTimes(1)
    expect(mockSendEmailExecute.mock.calls[0][0].channel).toBe('cloudflare-worker')
    expect(repo.items[0].status).toBe(IOutboxEventStatus.FAILED)
    expect(repo.items[0].permanentRecipientKeys).toEqual(['user'])
  })

  it('computes jittered durable outbox backoff schedule (1m -> 5m -> 15m -> 1h -> null on 5th)', () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    // u = 0 -> full base delay; u = 1 -> 70% of base delay
    expect(computeOutboxNextAttemptAt(1, now, () => 0)?.getTime()).toBe(now.getTime() + 60_000)
    expect(computeOutboxNextAttemptAt(1, now, () => 1)?.getTime()).toBe(now.getTime() + 42_000)
    expect(computeOutboxNextAttemptAt(2, now, () => 0)?.getTime()).toBe(now.getTime() + 300_000)
    expect(computeOutboxNextAttemptAt(3, now, () => 0)?.getTime()).toBe(now.getTime() + 900_000)
    expect(computeOutboxNextAttemptAt(4, now, () => 0)?.getTime()).toBe(now.getTime() + 3_600_000)
    expect(computeOutboxNextAttemptAt(5, now, () => 0)).toBeNull()
  })
})
