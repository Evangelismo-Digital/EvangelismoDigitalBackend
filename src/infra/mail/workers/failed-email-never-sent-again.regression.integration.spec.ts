/**
 * Regression — an e-mail that failed three times was never sent.
 *
 * What broke: a mail job uses the event's id as its own, and failed jobs stayed in
 * Redis for 7 days. When the event went back to waiting and was dispatched again,
 * BullMQ silently ignored the new job because the id was still taken. The event sat
 * in SENDING until the nightly purge, and a short SMTP outage lost the message for
 * good. The kept job also held the person's name, address and message.
 *
 * Defect: MAIL-01 (found reading the queue settings, 2026-12-26).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { smtp } = vi.hoisted(() => ({ smtp: vi.fn<(email: { to: string }) => Promise<unknown>>() }))
vi.mock('@infra/mail/brevo-mail-sender', () => ({
  BrevoMailSender: class {
    send = smtp
  },
}))
vi.mock('@infra/mail/cloudflare-worker-mail-sender', () => ({
  CloudflareWorkerMailSender: class {
    send = smtp
  },
}))
// The real waits are 10 s and 20 s; nothing else about the queue changes.
vi.mock('@common/messages/constants/workers/workers', async (original) => {
  const { WORKER_CONSTANTS } = await original<typeof import('@common/messages/constants/workers/workers')>()
  return { WORKER_CONSTANTS: { ...WORKER_CONSTANTS, QUEUE: { ...WORKER_CONSTANTS.QUEUE, BACKOFF_DELAY_MS: 10 } } }
})

import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { prisma } from '@infra/database/prisma'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { getMailQueue } from '@infra/mail/queue/mail-queue'
import { makeOutboxDispatchStrategyRegistry } from '@infra/outbox/jobs/make-outbox-dispatch-registry'
import { OutboxProcessor } from '@infra/outbox/jobs/outbox-processor'
import { PrismaOutboxRepository } from '@infra/outbox/repositories/prisma-outbox-event.repository'
import { closeAllRedisConnections } from '@infra/redis/clients/clients'
import { startMailWorker } from './mail-worker'

const outbox = new PrismaOutboxRepository(new DatabaseContext(), new PrismaErrorMapper({}), new PrismaErrorMapper({}))
const processor = new OutboxProcessor(outbox, makeOutboxDispatchStrategyRegistry())
const worker = startMailWorker(outbox)

const down = async () => Promise.reject(new Error('connect ECONNREFUSED smtp'))
const up = async () => ({ messageId: 'ok' })

const newForm = (email: string) =>
  prisma.outboxEvent.create({
    data: {
      type: 'FormSubmissionCreated',
      payload: { name: 'Maria', lastName: 'Souza', email, decisaoPorCristo: false },
    },
  })
const statusOf = async (publicId: string) =>
  (await prisma.outboxEvent.findUnique({ where: { publicId } }))?.status ?? 'erased'
const sentTo = (email: string) =>
  smtp.mock.calls.filter(
    ([message], call) => message.to === email && smtp.mock.settledResults[call].type === 'fulfilled',
  )
const until = (check: () => Promise<void>) => vi.waitFor(check, { timeout: 5_000, interval: 20 })

/** Simula a passagem da janela de backoff e executa a varredura de pendentes. */
const sweep = async () => {
  await prisma.outboxEvent.updateMany({ data: { nextAttemptAt: null } })
  await processor.processPendingEvents()
}

beforeEach(async () => {
  smtp.mockReset()
  await getMailQueue().obliterate({ force: true })
  await prisma.outboxEvent.deleteMany()
})

afterAll(async () => {
  await worker.close()
  await getMailQueue().obliterate({ force: true })
  await getMailQueue().close()
  await prisma.outboxEvent.deleteMany()
  await closeAllRedisConnections()
  await prisma.$disconnect()
})

describe('an e-mail that failed on every try', () => {
  it('is sent once the mail server is back, exactly once', async () => {
    smtp.mockImplementation(down)
    const { publicId } = await newForm('maria-outage@example.com')
    await sweep()
    await until(async () => expect(await statusOf(publicId)).toBe('PENDING'))

    smtp.mockImplementation(up)
    await sweep()

    await until(async () => expect(await statusOf(publicId)).toBe('erased'))
    expect(sentTo('maria-outage@example.com')).toHaveLength(1)
  })

  it('leaves no copy of the message in Redis', async () => {
    smtp.mockImplementation(down)
    const { publicId } = await newForm('maria-privacy@example.com')
    await sweep()
    await until(async () => expect(await statusOf(publicId)).toBe('PENDING'))

    expect(await getMailQueue().getJob(publicId)).toBeUndefined()
  })

  it('stops after 5 rounds and stays in Postgres as FAILED, for someone to look at', async () => {
    smtp.mockImplementation(down)
    const { publicId } = await newForm('maria-dead@example.com')
    for (let round = 0; round < 4; round++) {
      await sweep()
      await until(async () => expect(await statusOf(publicId)).toBe('PENDING'))
    }
    // 5th round exhausts MAX_DISPATCH_ATTEMPTS and transitions straight to FAILED
    await sweep()
    await until(async () => expect(await statusOf(publicId)).toBe('FAILED'))
    const tries = smtp.mock.calls.length

    await sweep()

    expect(await statusOf(publicId)).toBe('FAILED')
    expect(smtp.mock.calls).toHaveLength(tries)
  })
})

// Counterweight: forgetting the job must not mean forgetting that it was sent.
describe('an e-mail that was sent', () => {
  it('is not sent again when its event is delivered twice', async () => {
    smtp.mockImplementation(up)
    const event = await newForm('maria-twice@example.com')
    await sweep()
    await until(async () => expect(await statusOf(event.publicId)).toBe('erased'))
    const sent = smtp.mock.calls.length

    // As if the worker had died between sending and erasing the event.
    await prisma.outboxEvent.create({ data: { ...event, payload: event.payload as object } })
    await sweep()

    await until(async () => expect(await statusOf(event.publicId)).toBe('erased'))
    expect(smtp.mock.calls).toHaveLength(sent)
  })
})
