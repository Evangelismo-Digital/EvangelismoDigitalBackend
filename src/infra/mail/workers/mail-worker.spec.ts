import { UnrecoverableError } from 'bullmq'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { provider, captureError, logger } = vi.hoisted(() => {
  process.env.METRICS_ENABLED = 'true'
  return {
    provider: { send: vi.fn() },
    captureError: vi.fn(),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  }
})
vi.mock('@infra/logger', () => ({ logger }))
vi.mock('@infra/sentry/capture', () => ({ captureError }))
vi.mock('@infra/redis/clients/clients', async () => {
  const { fakeRedis } = await import('../../../testing/fake-redis.js')
  const redis = fakeRedis()
  return { getRedisCache: () => redis, createWorkerConnection: vi.fn() }
})
vi.mock('@infra/database/prisma', () => ({ prisma: {} }))
vi.mock('@infra/mail/factories/make-send-email.service', async () => {
  const { SendEmailUseCase } = await import('../services/send-email.service.js')
  return { makeSendEmailUseCase: () => new SendEmailUseCase(provider) }
})

import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { err } from '@common/utils/result'
import { JobAlreadyProcessingError } from '@infra/mail/errors/job-already-processing-error'
import { MailProviderError } from '@infra/mail/errors/mail-provider-error'
import { SmtpDispatchError } from '@infra/mail/errors/smtp-dispatch-error'
import type { IMailJobData } from '@infra/mail/interfaces/mail-job-data.interface'
import { InMemoryEmailSuppressionRepository } from '@infra/mail/repositories/in-memory-email-suppression.repository'
import { InMemoryMailChannelControlRepository } from '@infra/mail/repositories/in-memory-mail-channel-control.repository'
import { getRegistry } from '@infra/metrics'
import type { IOutboxDispatchData } from '@infra/outbox/interfaces/outbox-dispatch-data.interface'
import { InMemoryOutboxRepository } from '@infra/outbox/repositories/in-memory-outbox.repository'
import { IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { anOutboxEvent } from '../../../testing/an-outbox-event'
import { metricValue } from '../../../testing/metric-value'
import { getRedisCache } from '@infra/redis/clients/clients'
import type { fakeRedis } from '../../../testing/fake-redis'
import { createJobFailureHandler, createMailJobProcessor } from './mail-worker'

const redis = getRedisCache() as unknown as ReturnType<typeof fakeRedis>

const NOW = new Date('2026-12-31T12:00:00.000Z')
const PUBLIC_ID = '01a2c8e7-2914-724c-878b-f907d447e278'
const MINUTE = 60_000
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE)
const databaseIsDown = async () => err(new DatabaseQueryError(new Error('connection refused')))

const email: IMailJobData = {
  to: 'maria@example.com',
  channel: 'brevo',
  subject: 'Olá',
  message: 'Olá, Maria',
  html: '<p>Olá, Maria</p>',
}

let outbox: InMemoryOutboxRepository
let channels: InMemoryMailChannelControlRepository
let suppressions: InMemoryEmailSuppressionRepository
let data: IOutboxDispatchData

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ now: NOW })
  getRegistry()?.resetMetrics()
  redis.clear()
  provider.send.mockResolvedValue({ messageId: 'ok' })
  outbox = new InMemoryOutboxRepository()
  channels = new InMemoryMailChannelControlRepository()
  suppressions = new InMemoryEmailSuppressionRepository()
  data = { publicId: PUBLIC_ID, email, dispatchVersion: 1, attemptNumber: 1 }
  outbox.items = [
    anOutboxEvent({ status: IOutboxEventStatus.SENDING, attempts: 1, dispatchVersion: 1, sendingAt: NOW }),
  ]
  return () => {
    vi.useRealTimers()
  }
})

const run = (job: Partial<IOutboxDispatchData> = {}) =>
  createMailJobProcessor({ outboxRepository: outbox, channelControl: channels, suppressions })({
    data: { ...data, ...job },
  })
const event = () => outbox.items.at(0)
const answers = (kind: MailProviderError['kind'], retryAfterMs?: number) =>
  provider.send.mockRejectedValue(new MailProviderError(`provider says ${kind}`, kind, retryAfterMs))

describe('a job that may not send', () => {
  it.each([
    ['the event is gone', () => (outbox.items = [])],
    ['someone else claimed it', () => (outbox.items[0].dispatchVersion = 2)],
    ['it is no longer being sent', () => (outbox.items[0].status = IOutboxEventStatus.PENDING)],
  ])('does nothing when %s', async (_case, change) => {
    change()
    const before = structuredClone(outbox.items)

    await run()

    expect(provider.send).not.toHaveBeenCalled()
    expect(outbox.items).toEqual(before)
    expect(await metricValue('emails_skipped_total', { reason: 'stale' })).toBe(1)
  })

  it.each([
    [NOW, 0],
    [at(1), 1],
  ])('with a link that expires at %s, sends %i e-mail(s) and ends the event', async (expiresAt, sent) => {
    await run({ expiresAt: expiresAt.toISOString() })

    expect(provider.send).toHaveBeenCalledTimes(sent)
    expect(outbox.items).toHaveLength(0)
    expect(await metricValue('outbox_events_expired_total', { reason: 'too_late' })).toBe(1 - sent)
  })

  it('waits its turn while another try of the same e-mail is under way', async () => {
    await redis.set(`idempotency:email:${PUBLIC_ID}`, 'processing')

    await expect(run()).rejects.toBeInstanceOf(JobAlreadyProcessingError)

    expect(provider.send).not.toHaveBeenCalled()
    expect(await redis.get(`idempotency:email:${PUBLIC_ID}`)).toBe('processing')
    expect(await metricValue('emails_skipped_total', { reason: 'processing' })).toBe(1)
  })

  it('only erases the event when the e-mail already went out', async () => {
    await redis.set(`idempotency:email:${PUBLIC_ID}`, 'completed')

    await run()

    expect(provider.send).not.toHaveBeenCalled()
    expect(outbox.items).toHaveLength(0)
    expect(await metricValue('emails_skipped_total', { reason: 'already_sent' })).toBe(1)
  })

  it.each([
    ['the event', () => vi.spyOn(outbox, 'findByPublicId').mockImplementation(databaseIsDown)],
    ['the suppressed addresses', () => vi.spyOn(suppressions, 'findReason').mockImplementation(databaseIsDown)],
    ['the pause of the channel', () => vi.spyOn(channels, 'admit').mockImplementation(databaseIsDown)],
  ])('is tried again, without sending, when the database cannot answer about %s', async (_what, breakIt) => {
    breakIt()

    await expect(run()).rejects.toBeInstanceOf(DatabaseQueryError)

    expect(provider.send).not.toHaveBeenCalled()
    expect(event()?.status).toBe('SENDING')
    // The next try must not find the door closed by this one.
    expect(await redis.get(`idempotency:email:${PUBLIC_ID}`)).toBeNull()
  })
})

describe('an accepted e-mail', () => {
  it('goes out once, with its content and a key, and its event is erased', async () => {
    await run({ email: { ...email, replyTo: 'equipe@example.com' } })

    expect(provider.send).toHaveBeenCalledExactlyOnceWith({
      ...email,
      replyTo: 'equipe@example.com',
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
    })
    expect(outbox.items).toHaveLength(0)
    expect(await metricValue('emails_sent_total')).toBe(1)
    expect(await metricValue('emails_failed_total', { error_type: 'provider' })).toBe(0)
  })

  it('holds the door while sending, and remembers for a day that it went out', async () => {
    let during: string | null = null
    provider.send.mockImplementation(async () => {
      during = await redis.get(`idempotency:email:${PUBLIC_ID}`)
    })

    await run()

    expect(during).toBe('processing')
    expect(await redis.get(`idempotency:email:${PUBLIC_ID}`)).toBe('completed')
    expect(redis.ttlOf(`idempotency:email:${PUBLIC_ID}`)).toBe(86_400)
  })

  it('does not fail when Redis cannot write that down', async () => {
    provider.send.mockImplementation(async () => {
      redis.breakNext('set')
    })

    await run()

    expect(outbox.items).toHaveLength(0)
    expect(logger.warn).toHaveBeenCalledWith(
      { err: expect.any(Error) as unknown, publicId: PUBLIC_ID },
      'Redis não registrou o resultado do envio do e-mail',
    )
  })

  it('fails the job when the event cannot be erased, and the next try only erases it', async () => {
    outbox.shouldFailOn.deleteByVersion = true
    await expect(run()).rejects.toThrow('Falha injetada em deleteByVersion')

    outbox.shouldFailOn = {}
    await run()

    expect(provider.send).toHaveBeenCalledOnce()
    expect(outbox.items).toHaveLength(0)
  })

  it('counts as sent when the provider already had it', async () => {
    answers('duplicate')

    await run()

    expect(outbox.items).toHaveLength(0)
    expect(await redis.get(`idempotency:email:${PUBLIC_ID}`)).toBe('completed')
    expect(await metricValue('emails_failed_total', { error_type: 'provider' })).toBe(0)
  })
})

describe('the key that stops a second delivery', () => {
  const keyOf = async () => {
    await run().catch(() => undefined)
    return (provider.send.mock.lastCall?.[0] as { idempotencyKey: string }).idempotencyKey
  }

  it('is the same after no answer, and another after each refusal', async () => {
    provider.send.mockRejectedValue(new Error('timeout'))
    const first = await keyOf()
    expect(await keyOf()).toBe(first)

    answers('unavailable')
    expect(await keyOf()).toBe(first)
    const second = await keyOf()
    const third = await keyOf()

    expect(new Set([first, second, third]).size).toBe(3)
    expect(redis.ttlOf(`refusals:email:${PUBLIC_ID}`)).toBe(3_600)
  })
})

describe('an e-mail the provider will never take', () => {
  it('fails for good at once, is counted and reported once, and the job ends', async () => {
    answers('rejected')

    await run()

    expect(event()).toMatchObject({ status: 'FAILED', lastErrorCode: 'PROVIDER_PERMANENT', failedAt: NOW })
    expect(await metricValue('outbox_events_marked_as_terminal_fail_total', { reason: 'PROVIDER_PERMANENT' })).toBe(1)
    expect(await metricValue('emails_permanent_rejections_total')).toBe(1)
    expect(await metricValue('emails_failed_total', { error_type: 'provider' })).toBe(1)
    expect(captureError).toHaveBeenCalledExactlyOnceWith(expect.any(SmtpDispatchError), {
      publicId: PUBLIC_ID,
      reason: 'PROVIDER_PERMANENT',
    })
  })

  it('is tried again when the database cannot record that', async () => {
    answers('rejected')
    outbox.shouldFailOn.markTerminalFailed = true

    await expect(run()).rejects.toThrow('Falha injetada em markTerminalFailed')

    expect(await metricValue('outbox_events_marked_as_terminal_fail_total', { reason: 'PROVIDER_PERMANENT' })).toBe(0)
  })
})

describe('a provider in trouble', () => {
  it.each([
    ['an error', 'provider', () => answers('unavailable')],
    ['nothing', 'no_answer', () => provider.send.mockRejectedValue(new Error('timeout'))],
  ])('that answers %s fails the job, so the queue tries again', async (_answer, errorType, breakIt) => {
    breakIt()

    await expect(run()).rejects.toBeInstanceOf(SmtpDispatchError)

    expect(event()).toMatchObject({ status: 'SENDING', attempts: 1 })
    expect(await redis.get(`idempotency:email:${PUBLIC_ID}`)).toBeNull()
    expect(await metricValue('emails_failed_total', { error_type: errorType })).toBe(1)
  })
})

describe('a channel that stops', () => {
  it('for quota: the e-mail waits until the next day and keeps its attempt', async () => {
    answers('quota')

    await run()

    const tomorrow = new Date('2027-01-01T00:05:00.000Z')
    expect(event()).toMatchObject({
      status: 'PENDING',
      attempts: 0,
      nextAttemptAt: tomorrow,
      lastErrorCode: 'QUOTA_EXCEEDED',
    })
    expect(await channels.admit('brevo', NOW)).toMatchObject({ value: { kind: 'closed', until: tomorrow } })
    expect(await channels.admit('cloudflare-worker', NOW)).toMatchObject({ value: { kind: 'open' } })
  })

  it('for quota, with a given wait: waits exactly that', async () => {
    answers('quota', 90_000)

    await run()

    expect(event()?.nextAttemptAt).toEqual(new Date(NOW.getTime() + 90_000))
  })

  it('for refused credentials: the e-mail waits 15 minutes and keeps its attempt', async () => {
    answers('refused')

    await run()

    expect(event()).toMatchObject({ attempts: 0, nextAttemptAt: at(15), lastErrorCode: 'CREDENTIALS_REFUSED' })
    expect(await channels.getChannelState('brevo', NOW)).toMatchObject({ value: { reason: 'CREDENTIALS_REFUSED' } })
  })

  it('and already stopped: the provider is not even called', async () => {
    await channels.pauseChannel('brevo', at(60), 'QUOTA_EXCEEDED')

    await run()

    expect(provider.send).not.toHaveBeenCalled()
    expect(event()).toMatchObject({ status: 'PENDING', attempts: 0, nextAttemptAt: at(60) })
    expect(await metricValue('emails_skipped_total', { reason: 'channel_paused' })).toBe(1)
  })

  it.each([
    [60, 1],
    [61, 0],
  ])('until minute 60: a reset that expires at minute %i is dropped %i time(s)', async (minute, dropped) => {
    await channels.pauseChannel('brevo', at(60), 'QUOTA_EXCEEDED')

    await run({ expiresAt: at(minute).toISOString() })

    expect(outbox.items).toHaveLength(1 - dropped)
    expect(await metricValue('outbox_events_expired_total', { reason: 'channel_paused' })).toBe(dropped)
  })

  it.each([
    ['the pause', () => vi.spyOn(channels, 'pauseChannel').mockImplementation(databaseIsDown)],
    ['the wait of the e-mail', () => (outbox.shouldFailOn.revertSendingToPending = true)],
  ])('is tried again when the database cannot record %s', async (_what, breakIt) => {
    answers('quota')
    breakIt()

    await expect(run()).rejects.toThrow()

    expect(event()?.status).toBe('SENDING')
  })
})

describe('the e-mail that finds out whether the credentials work again', () => {
  const isOpen = async () => {
    const state = await channels.getChannelState('brevo')
    return state.success && state.value.status === 'open'
  }

  beforeEach(async () => {
    await channels.pauseChannel('brevo', NOW, 'CREDENTIALS_REFUSED')
  })

  it.each<[string, boolean, () => unknown]>([
    ['accepted', true, () => undefined],
    ['refused only for its own address', true, () => answers('rejected')],
    ['refused for the credentials', false, () => answers('refused')],
    ['left without an answer', false, () => provider.send.mockRejectedValue(new Error('timeout'))],
  ])('%s: the channel reopens? %s', async (_result, reopens, arrange) => {
    arrange()

    await run().catch(() => undefined)

    expect(provider.send).toHaveBeenCalledOnce()
    expect(await isOpen()).toBe(reopens)
  })

  it('still counts as sent when the database cannot reopen the channel', async () => {
    vi.spyOn(channels, 'reopenAfterProbe').mockImplementation(databaseIsDown)

    await run()

    expect(outbox.items).toHaveLength(0)
    expect(logger.error).toHaveBeenCalledWith(
      { channel: 'brevo', err: expect.any(DatabaseQueryError) as unknown },
      'Falha ao reabrir o canal de e-mail',
    )
  })

  it('no ordinary e-mail reopens a channel', async () => {
    const reopen = vi.spyOn(channels, 'reopenAfterProbe')

    await run({ email: { ...email, channel: 'cloudflare-worker' } })

    expect(provider.send).toHaveBeenCalledOnce()
    expect(reopen).not.toHaveBeenCalled()
  })
})

describe('a suppressed address', () => {
  it.each([
    ['SPAM', false, 0],
    ['HARD_BOUNCE', false, 0],
    ['SPAM', true, 1],
    ['BLOCKED', true, 1],
    ['HARD_BOUNCE', true, 0],
    ['INVALID_EMAIL', true, 0],
  ] as const)('after %s, e-mail asked for by the person: %s, is sent %i time(s)', async (reason, asked, sent) => {
    await suppressions.upsertSuppression('maria@example.com', reason)

    await run({ email: { ...email, requestedByRecipient: asked } })

    expect(provider.send).toHaveBeenCalledTimes(sent)
    expect(outbox.items).toHaveLength(0)
    expect(await metricValue('emails_skipped_total', { reason: 'suppressed' })).toBe(1 - sent)
    expect(await metricValue('outbox_events_marked_as_terminal_fail_total', { reason: 'PROVIDER_PERMANENT' })).toBe(0)
  })

  it('is not looked up for the staff list', async () => {
    await suppressions.upsertSuppression('staff-list', 'SPAM')

    await run({ email: { ...email, to: 'staff-list', channel: 'cloudflare-worker' } })

    expect(provider.send).toHaveBeenCalledOnce()
  })

  it('never appears in the logs', async () => {
    await suppressions.upsertSuppression('maria@example.com', 'SPAM')

    await run()

    expect(JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls])).not.toContain('maria@example.com')
  })
})

describe('when a try of the job failed', () => {
  const failed = (error: Error, attemptsMade: number, job: Partial<IOutboxDispatchData> = {}, attempts?: number) =>
    createJobFailureHandler(outbox)(
      { id: 'job-1', attemptsMade, opts: { attempts }, data: { ...data, ...job } } as never,
      error,
    )

  it('changes nothing while the queue still has tries', async () => {
    await failed(new Error('timeout'), 2, {}, 3)

    expect(event()?.status).toBe('SENDING')
  })

  it('sends the event back to wait for its next cycle after the last one', async () => {
    await failed(new Error('timeout'), 3, {}, 3)

    expect(event()).toMatchObject({ status: 'PENDING', attempts: 1, lastErrorCode: 'TRANSIENT_RETRY' })
    const wait = Number(event()?.nextAttemptAt?.getTime()) - NOW.getTime()
    expect(wait).toBeGreaterThanOrEqual(42_000)
    expect(wait).toBeLessThanOrEqual(60_000)
  })

  it('takes a job without a number of tries as having one', async () => {
    await failed(new Error('timeout'), 1)

    expect(event()?.status).toBe('PENDING')
  })

  it('blames a worker that died, not the provider, and the event gets its next cycle', async () => {
    await failed(new UnrecoverableError('job stalled more than allowable limit'), 0, {}, 3)

    expect(event()).toMatchObject({ status: 'PENDING', lastErrorCode: 'WORKER_LOST' })
  })

  it('fails the event for good, counted and reported, after the last cycle', async () => {
    const error = new Error('timeout')

    await failed(error, 3, { attemptNumber: 5 }, 3)

    expect(event()).toMatchObject({ status: 'FAILED', lastErrorCode: 'TRANSIENT_EXHAUSTED' })
    expect(await metricValue('outbox_events_marked_as_terminal_fail_total', { reason: 'TRANSIENT_EXHAUSTED' })).toBe(1)
    expect(captureError).toHaveBeenCalledExactlyOnceWith(error, { publicId: PUBLIC_ID, reason: 'TRANSIENT_EXHAUSTED' })
  })

  it('leaves an event that is no longer its own alone', async () => {
    outbox.items[0].dispatchVersion = 2

    await failed(new Error('timeout'), 3, { attemptNumber: 5 }, 3)

    expect(event()?.status).toBe('SENDING')
    expect(captureError).not.toHaveBeenCalled()
  })

  it('never throws: a database outage here is reported, and the recovery cycle takes over', async () => {
    outbox.shouldFailOn.revertSendingToPending = true

    await failed(new Error('timeout'), 3, {}, 3)

    expect(captureError).toHaveBeenCalledExactlyOnceWith(expect.any(Error), { jobId: 'job-1' })
  })

  it('logs why, with the cause, even when BullMQ no longer has the job', async () => {
    const cause = new Error('HTTP 503')

    await createJobFailureHandler(outbox)(undefined, new Error('send failed', { cause }))

    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      { jobId: undefined, err: expect.any(Error) as unknown, cause },
      'Falha ao enviar o e-mail',
    )
  })
})
