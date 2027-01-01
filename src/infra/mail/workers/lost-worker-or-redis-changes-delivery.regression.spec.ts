/**
 * Regression — what happened around the send decided the fate of the e-mail.
 *
 * What broke:
 *  - MAIL-02: the write in Redis that says "sent" was part of the send. When it failed, an
 *    e-mail already delivered was tried again, and the person got it twice.
 *  - MAIL-03: a worker that died twice in the middle of an e-mail made BullMQ give up with
 *    "job stalled…", read here as a refusal by the provider: failed for good at the first cycle.
 *  - MAIL-04: any accepted e-mail erased the pause of the channel, so one that was already on
 *    its way when the quota ended sent the whole queue against the limit again.
 *
 * All reproduced before the change (2026-12-31).
 */
import { UnrecoverableError } from 'bullmq'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { provider } = vi.hoisted(() => ({ provider: { send: vi.fn() } }))
vi.mock('@infra/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@infra/database/prisma', () => ({ prisma: {} }))
vi.mock('@infra/redis/clients/clients', async () => {
  const { fakeRedis } = await import('../../../testing/fake-redis.js')
  const redis = fakeRedis()
  return { getRedisCache: () => redis, createWorkerConnection: vi.fn() }
})
vi.mock('@infra/mail/factories/make-send-email.service', async () => {
  const { SendEmailUseCase } = await import('../services/send-email.service.js')
  return { makeSendEmailUseCase: () => new SendEmailUseCase(provider) }
})

import { InMemoryEmailSuppressionRepository } from '@infra/mail/repositories/in-memory-email-suppression.repository'
import { InMemoryMailChannelControlRepository } from '@infra/mail/repositories/in-memory-mail-channel-control.repository'
import { InMemoryOutboxRepository } from '@infra/outbox/repositories/in-memory-outbox.repository'
import { IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { getRedisCache } from '@infra/redis/clients/clients'
import { anOutboxEvent } from '../../../testing/an-outbox-event'
import type { fakeRedis } from '../../../testing/fake-redis'
import { createJobFailureHandler, createMailJobProcessor } from './mail-worker'

const redis = getRedisCache() as unknown as ReturnType<typeof fakeRedis>
const event = anOutboxEvent({ status: IOutboxEventStatus.SENDING, attempts: 1, dispatchVersion: 1 })
const data = {
  publicId: event.publicId,
  dispatchVersion: 1,
  attemptNumber: 1,
  email: { to: 'maria@example.com', channel: 'brevo', subject: 's', message: 'm', html: 'h' },
} as const

let outbox: InMemoryOutboxRepository
let channels: InMemoryMailChannelControlRepository

beforeEach(() => {
  provider.send.mockReset().mockResolvedValue({ messageId: 'ok' })
  redis.clear()
  outbox = new InMemoryOutboxRepository()
  outbox.items = [{ ...event }]
  channels = new InMemoryMailChannelControlRepository()
})

const run = () =>
  createMailJobProcessor({
    outboxRepository: outbox,
    channelControl: channels,
    suppressions: new InMemoryEmailSuppressionRepository(),
  })({ data })
const jobFailed = (error: Error, attemptsMade: number) =>
  createJobFailureHandler(outbox)({ id: 'j', attemptsMade, opts: { attempts: 3 }, data } as never, error)

describe('Redis failing right after the e-mail went out (MAIL-02)', () => {
  it('does not send it a second time', async () => {
    provider.send.mockImplementation(async () => redis.breakNext('set'))

    // What BullMQ does with a job that throws.
    await run().catch(() => run())

    expect(provider.send).toHaveBeenCalledOnce()
    expect(outbox.items).toHaveLength(0)
  })

  it('counterweight: failing before it, the e-mail is still sent', async () => {
    redis.breakNext('set')

    await run().catch(() => run())

    expect(provider.send).toHaveBeenCalledOnce()
  })
})

describe('a worker that dies in the middle of an e-mail (MAIL-03)', () => {
  it('gives the e-mail its next cycle: the provider refused nothing', async () => {
    await jobFailed(new UnrecoverableError('job stalled more than allowable limit'), 0)

    expect(outbox.items[0]).toMatchObject({ status: 'PENDING', lastErrorCode: 'WORKER_LOST' })
  })

  it('counterweight: an ordinary failure with tries left is still left to the queue', async () => {
    await jobFailed(new Error('timeout'), 1)

    expect(outbox.items[0].status).toBe('SENDING')
  })
})

describe('an e-mail accepted after the quota ended (MAIL-04)', () => {
  const inAnHour = new Date(Date.now() + 3_600_000)

  it('does not reopen the channel', async () => {
    provider.send.mockImplementation(() => channels.pauseChannel('brevo', inAnHour, 'QUOTA_EXCEEDED'))

    await run()

    expect(await channels.admit('brevo')).toMatchObject({ value: { kind: 'closed', until: inAnHour } })
  })

  it('counterweight: accepted as the probe of refused credentials, it does', async () => {
    await channels.pauseChannel('brevo', new Date(0), 'CREDENTIALS_REFUSED')

    await run()

    expect(await channels.admit('brevo')).toMatchObject({ value: { kind: 'open' } })
  })
})
