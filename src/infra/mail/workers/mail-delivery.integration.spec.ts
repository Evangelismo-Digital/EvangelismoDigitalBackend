/**
 * Integration — what happens to one e-mail for each answer a provider can give, through the
 * production path (event → dispatch → mail queue → worker → HTTP) on real Postgres and Redis.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@common/messages/constants/workers/workers', async (original) => {
  const { WORKER_CONSTANTS } = await original<typeof import('@common/messages/constants/workers/workers')>()
  return { WORKER_CONSTANTS: { ...WORKER_CONSTANTS, QUEUE: { ...WORKER_CONSTANTS.QUEUE, BACKOFF_DELAY_MS: 10 } } }
})

import { prisma } from '@infra/database/prisma'
import { getRedisCache } from '@infra/redis/clients/clients'
import { PrismaMailChannelControlRepository } from '@infra/mail/repositories/prisma-mail-channel-control.repository'
import { retryFailedOutboxEvent } from '@infra/outbox/jobs/outbox-triage'
import {
  type DeliveryHarness,
  passwordReset,
  refusal,
  staffEmail,
  startDeliveryHarness,
  visitorEmail,
} from '../../../testing/delivery-harness'

const MINUTE = 60_000
let delivery: DeliveryHarness

beforeAll(async () => {
  delivery = await startDeliveryHarness()
})
beforeEach(async () => {
  await delivery.reset()
})
afterAll(async () => {
  await delivery.stop()
})

const brevoRecipients = () => delivery.brevo.calls.map((mail) => mail.to[0].email)
const keysSent = () => delivery.brevo.calls.map((mail) => mail.headers?.idempotencyKey)
const channel = (name: 'brevo' | 'cloudflare-worker') =>
  prisma.mailChannelControl.findUnique({ where: { channel: name } })

/** Makes the pause look over, as if its time had passed. */
const endPause = () => prisma.mailChannelControl.updateMany({ data: { pausedUntil: new Date(Date.now() - 1_000) } })

describe('an accepted e-mail', () => {
  it('goes to its own provider only, and its event is erased', async () => {
    const visitor = await delivery.save(visitorEmail())
    const staff = await delivery.save(staffEmail())

    await delivery.dispatch(visitor)
    await delivery.dispatch(staff)
    await delivery.untilStatus(visitor, 'erased')
    await delivery.untilStatus(staff, 'erased')

    expect(brevoRecipients()).toEqual(['maria@example.com'])
    expect(delivery.relay.calls).toHaveLength(1)
  })

  it('is not sent twice when Redis fails right after it went out', async () => {
    const set = vi.spyOn(getRedisCache(), 'set')
    delivery.brevo.answer = () => {
      set.mockRejectedValueOnce(new Error('Redis went away'))
      return { status: 201, body: '{}' }
    }
    const publicId = await delivery.save(visitorEmail())

    await delivery.dispatch(publicId)
    await delivery.untilStatus(publicId, 'erased')
    set.mockRestore()

    expect(delivery.brevo.calls).toHaveLength(1)
  })

  it('is not sent by a job whose claim is over', async () => {
    const publicId = await delivery.save(visitorEmail())
    const row = await delivery.find(publicId)
    const claim = vi.spyOn(delivery.outbox, 'claim').mockImplementationOnce(async (filter) => {
      claim.mockRestore()
      const won = await delivery.outbox.claim(filter)
      // Someone else took the event over before the job ran.
      await prisma.outboxEvent.update({ where: { publicId }, data: { dispatchVersion: { increment: 1 } } })
      return won
    })

    await delivery.dispatch(publicId)
    await vi.waitFor(async () => expect((await delivery.find(publicId))?.dispatchVersion).toBe(2))
    await new Promise((resolve) => setTimeout(resolve, 300))

    expect(row?.dispatchVersion).toBe(0)
    expect(delivery.brevo.calls).toHaveLength(0)
  })
})

describe('the key that stops Brevo from delivering twice', () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

  it('stays the same while nobody knows whether Brevo took the e-mail', async () => {
    let tries = 0
    delivery.brevo.answer = () => (++tries < 3 ? 'reset' : { status: 201, body: '{}' })
    const publicId = await delivery.save(visitorEmail())

    await delivery.dispatch(publicId)
    await delivery.untilStatus(publicId, 'erased')

    expect(keysSent()).toHaveLength(3)
    expect(new Set(keysSent()).size).toBe(1)
    expect(keysSent()[0]).toMatch(UUID)
  })

  it('changes after a refusal, or the refused key could hide the next try', async () => {
    let tries = 0
    delivery.brevo.answer = () => (++tries < 2 ? refusal(503) : { status: 201, body: '{}' })
    const publicId = await delivery.save(visitorEmail())

    await delivery.dispatch(publicId)
    await delivery.untilStatus(publicId, 'erased')

    expect(new Set(keysSent()).size).toBe(2)
  })

  it('counts as sent when Brevo says it already has it', async () => {
    delivery.brevo.answer = () => refusal(400, 'duplicate_parameter', 'idempotencyKey already used')
    const publicId = await delivery.save(visitorEmail())

    await delivery.dispatch(publicId)
    await delivery.untilStatus(publicId, 'erased')

    expect(delivery.brevo.calls).toHaveLength(1)
  })
})

describe('an e-mail the provider will never take', () => {
  it('fails for good at once, and only it', async () => {
    delivery.brevo.answer = () => refusal(400, 'invalid_parameter', 'email is not valid')
    const visitor = await delivery.save(visitorEmail())
    const staff = await delivery.save(staffEmail())

    await delivery.dispatch(visitor)
    await delivery.dispatch(staff)
    await delivery.untilStatus(visitor, 'FAILED')
    await delivery.untilStatus(staff, 'erased')

    expect(delivery.brevo.calls).toHaveLength(1)
    expect(await delivery.find(visitor)).toMatchObject({ lastErrorCode: 'PROVIDER_PERMANENT', attempts: 1 })
  })

  it('is really sent when an operator retries it', async () => {
    delivery.relay.answer = () => refusal(422, 'E_VALIDATION_ERROR')
    const publicId = await delivery.save(staffEmail())
    await delivery.dispatch(publicId)
    await delivery.untilStatus(publicId, 'FAILED')

    delivery.relay.answer = () => ({ status: 200, body: '{}' })
    await retryFailedOutboxEvent(delivery.outbox, publicId)
    await delivery.untilStatus(publicId, 'erased')

    expect(delivery.relay.calls).toHaveLength(2)
    expect(delivery.brevo.calls).toHaveLength(0)
  })
})

describe('a provider in trouble', () => {
  it('is tried three times, then the e-mail waits for the next cycle', async () => {
    delivery.brevo.answer = () => refusal(500)
    const publicId = await delivery.save(visitorEmail())

    await delivery.dispatch(publicId)
    await delivery.untilStatus(publicId, 'PENDING')

    expect(delivery.brevo.calls).toHaveLength(3)
    const event = await delivery.find(publicId)
    expect(event).toMatchObject({ attempts: 1, lastErrorCode: 'TRANSIENT_RETRY' })
    expect(event?.nextAttemptAt?.getTime()).toBeGreaterThan(Date.now() + 30_000)
  })
})

describe('Brevo out of credits', () => {
  it('pauses only Brevo until the next day, and no attempt is lost', async () => {
    delivery.brevo.answer = () => refusal(402, 'not_enough_credits')
    const visitor = await delivery.save(visitorEmail())
    const staff = await delivery.save(staffEmail())

    await delivery.dispatch(visitor)
    await delivery.dispatch(staff)
    await delivery.untilStatus(visitor, 'PENDING')
    await delivery.untilStatus(staff, 'erased')

    expect(delivery.brevo.calls).toHaveLength(1)
    expect(await delivery.find(visitor)).toMatchObject({ attempts: 0, lastErrorCode: 'QUOTA_EXCEEDED' })
    expect((await channel('brevo'))?.pausedUntil?.getUTCHours()).toBe(0)
    expect(await channel('cloudflare-worker')).toBeNull()
  })

  it('does not call Brevo again while the pause lasts, and goes on by itself after it', async () => {
    delivery.brevo.answer = () => refusal(402, 'not_enough_credits')
    const publicId = await delivery.save(visitorEmail())
    await delivery.dispatch(publicId)
    await delivery.untilStatus(publicId, 'PENDING')

    await delivery.dispatch(publicId)
    await delivery.untilStatus(publicId, 'PENDING')
    expect(delivery.brevo.calls).toHaveLength(1)

    delivery.brevo.answer = () => ({ status: 201, body: '{}' })
    await endPause()
    await delivery.dispatch(publicId)
    await delivery.untilStatus(publicId, 'erased')
    expect(delivery.brevo.calls).toHaveLength(2)
  })

  it('is not reopened by an e-mail that was already on its way', async () => {
    delivery.brevo.answer = () => ({ status: 201, body: '{}' })
    const control = new PrismaMailChannelControlRepository()
    const until = new Date(Date.now() + 60 * MINUTE)
    const real = delivery.brevo.answer
    delivery.brevo.answer = (mail) => {
      void control.pauseChannel('brevo', until, 'QUOTA_EXCEEDED')
      return real(mail)
    }
    const publicId = await delivery.save(visitorEmail())

    await delivery.dispatch(publicId)
    await delivery.untilStatus(publicId, 'erased')

    await vi.waitFor(async () => expect((await channel('brevo'))?.pausedUntil).toEqual(until))
  })

  it('drops a password reset that would expire before the pause ends', async () => {
    delivery.brevo.answer = () => refusal(402, 'not_enough_credits')
    const publicId = await delivery.save(passwordReset())
    await prisma.mailChannelControl.create({
      data: { channel: 'brevo', pausedUntil: new Date(Date.now() + 60 * MINUTE), pauseReason: 'QUOTA_EXCEEDED' },
    })

    await delivery.dispatch(publicId)
    await delivery.untilStatus(publicId, 'erased')

    expect(delivery.brevo.calls).toHaveLength(0)
  })
})

describe.each([401, 403, 404])('credentials or address refused with %i', (status) => {
  it('pauses the channel without failing the e-mail', async () => {
    delivery.brevo.answer = () => refusal(status, 'unauthorized')
    const publicId = await delivery.save(visitorEmail())

    await delivery.dispatch(publicId)
    await delivery.untilStatus(publicId, 'PENDING')

    expect(delivery.brevo.calls).toHaveLength(1)
    expect(await delivery.find(publicId)).toMatchObject({ attempts: 0, lastErrorCode: 'CREDENTIALS_REFUSED' })
    expect(await channel('brevo')).toMatchObject({ pauseReason: 'CREDENTIALS_REFUSED' })
  })
})

describe('a channel paused for refused credentials', () => {
  async function pausedWithWaiting(count: number): Promise<string[]> {
    delivery.brevo.answer = () => refusal(401, 'unauthorized')
    const waiting = await Promise.all(
      Array.from({ length: count }, (_, i) => delivery.save(visitorEmail(`p${i}@e.com`))),
    )
    await delivery.dispatch(waiting[0])
    await delivery.untilStatus(waiting[0], 'PENDING')
    delivery.brevo.calls.length = 0
    await endPause()
    return waiting
  }

  it('tries a single e-mail when the wait is over, and stays paused when it is refused', async () => {
    const waiting = await pausedWithWaiting(4)

    await Promise.all(waiting.map((publicId) => delivery.dispatch(publicId)))
    for (const publicId of waiting) await delivery.untilStatus(publicId, 'PENDING')

    expect(delivery.brevo.calls).toHaveLength(1)
    const state = await channel('brevo')
    expect(state?.pauseReason).toBe('CREDENTIALS_REFUSED')
    expect(state?.pausedUntil?.getTime()).toBeGreaterThan(Date.now() + 14 * MINUTE)
  })

  it('reopens as soon as that one is accepted', async () => {
    const waiting = await pausedWithWaiting(3)
    delivery.brevo.answer = () => ({ status: 201, body: '{}' })

    await delivery.dispatch(waiting[0])
    await delivery.untilStatus(waiting[0], 'erased')
    expect(await channel('brevo')).toMatchObject({ pauseReason: null, pausedUntil: null })

    await Promise.all(waiting.slice(1).map((publicId) => delivery.dispatch(publicId)))
    for (const publicId of waiting) await delivery.untilStatus(publicId, 'erased')
    expect(delivery.brevo.calls).toHaveLength(3)
  })
})

describe('an address that must not receive e-mail', () => {
  const suppress = (reason: string) => prisma.emailSuppression.create({ data: { email: 'maria@example.com', reason } })

  it.each(['SPAM', 'BLOCKED', 'HARD_BOUNCE', 'INVALID_EMAIL'])(
    'gets no welcome after %s: the event ends',
    async (reason) => {
      await suppress(reason)
      const publicId = await delivery.save(visitorEmail('Maria@Example.com'))

      await delivery.dispatch(publicId)
      await delivery.untilStatus(publicId, 'erased')

      expect(delivery.brevo.calls).toHaveLength(0)
    },
  )

  it.each([
    ['SPAM', 1],
    ['BLOCKED', 1],
    ['HARD_BOUNCE', 0],
    ['INVALID_EMAIL', 0],
  ])('after %s, a password reset is sent %i time(s)', async (reason, times) => {
    await suppress(reason)
    const publicId = await delivery.save(passwordReset())

    await delivery.dispatch(publicId)
    await delivery.untilStatus(publicId, 'erased')

    expect(delivery.brevo.calls).toHaveLength(times)
  })
})
