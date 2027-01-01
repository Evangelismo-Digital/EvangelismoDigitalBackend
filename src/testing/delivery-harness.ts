import type { Worker } from 'bullmq'
import { vi } from 'vitest'
import { env } from '@config/env/index'
import { prisma } from '@infra/database/prisma'
import { getMailQueue } from '@infra/mail/queue/mail-queue'
import { startMailWorker } from '@infra/mail/workers/mail-worker'
import { makeOutboxRepository } from '@infra/outbox/factories/make-outbox-repository'
import type { OutboxEventInput } from '@infra/outbox/interfaces/outbox-event-input'
import { makeOutboxDispatchStrategyRegistry } from '@infra/outbox/jobs/make-outbox-dispatch-registry'
import { OutboxProcessor } from '@infra/outbox/jobs/outbox-processor'
import { closeOutboxDispatchQueue, getOutboxDispatchQueue } from '@infra/outbox/queue/outbox-dispatch-queue'
import { startOutboxDispatchWorker } from '@infra/outbox/workers/outbox-dispatch-worker'
import { closeAllRedisConnections, getRedisCache } from '@infra/redis/clients/clients'
import { type Answer, startFakeHttpServer } from './fake-http-server'

interface BrevoBody {
  to: { email: string }[]
  subject: string
  headers?: { idempotencyKey?: string }
}

const ACCEPTED: Answer = { status: 201, body: '{"messageId":"<fake@provider>"}' }

/** `{"code": …}` with this status, as both providers answer. */
export const refusal = (status: number, code = 'refused', message = ''): Answer => ({
  status,
  body: JSON.stringify({ code, message }),
})

/**
 * The production path from a saved event to the provider: real Postgres, Redis, queues and
 * workers; only the two providers are fake servers, and each decides its own answers.
 * The suite must shorten the queue's waits (`fastRetries`) before importing this file.
 */
export async function startDeliveryHarness() {
  const brevo = { calls: [] as BrevoBody[], answer: (_mail: BrevoBody): Answer => ACCEPTED }
  const relay = { calls: [] as { subject: string }[], answer: (): Answer => ACCEPTED }

  const brevoServer = await startFakeHttpServer((_path, body) => {
    const mail = JSON.parse(body) as BrevoBody
    brevo.calls.push(mail)
    return brevo.answer(mail)
  })
  const relayServer = await startFakeHttpServer((_path, body) => {
    relay.calls.push(JSON.parse(body) as { subject: string })
    return relay.answer()
  })
  Object.assign(env, {
    BREVO_API_BASE_URL: brevoServer.url,
    CLOUDFLARE_EMAIL_NOTIFY_URL: `${relayServer.url}/send`,
    CLOUDFLARE_EMAIL_NOTIFY_SECRET: 'delivery-harness-secret',
    SMTP_CIRCUIT_BREAKER_ENABLED: false,
    MAIL_RATE_LIMIT_MAX: 1_000,
  })

  const outbox = makeOutboxRepository()
  const processor = new OutboxProcessor(outbox, makeOutboxDispatchStrategyRegistry())
  const workers: Worker[] = [startMailWorker(outbox), startOutboxDispatchWorker(processor)]

  const find = (publicId: string) => prisma.outboxEvent.findUnique({ where: { publicId } })

  async function reset() {
    brevo.calls.length = 0
    relay.calls.length = 0
    brevo.answer = () => ACCEPTED
    relay.answer = () => ACCEPTED
    await getMailQueue().obliterate({ force: true })
    await getOutboxDispatchQueue().obliterate({ force: true })
    await getRedisCache().flushdb()
    await prisma.outboxEvent.deleteMany()
    await prisma.mailChannelControl.deleteMany()
    await prisma.emailSuppression.deleteMany()
  }

  return {
    brevo,
    relay,
    outbox,
    processor,
    find,
    reset,
    /** Saves an event the way the API does, without waking the worker. */
    save: async ({ expiresAt, ...input }: OutboxEventInput) =>
      (await prisma.outboxEvent.create({ data: { ...input, expiresAt: expiresAt ?? null } })).publicId,
    /** Sends what is waiting for this event now, as if its wait were over. */
    dispatch: async (publicId: string) => {
      await prisma.outboxEvent.updateMany({ where: { publicId }, data: { nextAttemptAt: null } })
      return processor.processByPublicId(publicId)
    },
    /** `erased` = delivered (or dropped on purpose): the event is gone. */
    untilStatus: (publicId: string, status: 'PENDING' | 'FAILED' | 'erased') =>
      vi.waitFor(
        async () => {
          const now = (await find(publicId))?.status ?? 'erased'
          if (now !== status) throw new Error(`event is ${now}, not ${status} yet`)
        },
        { timeout: 8_000, interval: 20 },
      ),
    stop: async () => {
      await Promise.all(workers.map((worker) => worker.close()))
      await reset()
      await closeOutboxDispatchQueue()
      await getMailQueue().close()
      await closeAllRedisConnections()
      await prisma.$disconnect()
      brevoServer.stop()
      relayServer.stop()
    },
  }
}

export type DeliveryHarness = Awaited<ReturnType<typeof startDeliveryHarness>>

export const visitorEmail = (email = 'maria@example.com'): OutboxEventInput => ({
  type: 'FormVisitorEmailRequested',
  payload: { name: 'Maria', email, decisaoPorCristo: false },
})

export const staffEmail = (): OutboxEventInput => ({
  type: 'FormStaffEmailRequested',
  payload: { name: 'Maria', lastName: 'Souza', email: 'maria@example.com', decisaoPorCristo: false },
})

export const passwordReset = (email = 'maria@example.com', expiresAt = new Date(Date.now() + 30 * 60_000)) =>
  ({
    type: 'PasswordResetRequested',
    payload: { userPublicId: 'u', name: 'Maria', email, token: 'raw-token', tokenExpiresAt: expiresAt.toISOString() },
    expiresAt,
  }) satisfies OutboxEventInput
