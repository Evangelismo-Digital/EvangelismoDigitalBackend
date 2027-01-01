/**
 * Integration — every scheduled cleanup, run by the production worker against real
 * Postgres and Redis: what leaves the database, and what must stay.
 *
 * Each case sits just before and just after its limit, so a wrong unit (days for
 * hours) or a flipped comparison fails here.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarketingConsentStatus, OutboxEventStatus } from '@prisma/client'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { prisma } from '@infra/database/prisma'
import { getRegistry } from '@infra/metrics'
import { getMailQueue } from '@infra/mail/queue/mail-queue'
import { catchUpMissedCleanups } from './maintenance-catch-up'
import { startMaintenanceHarness } from '../../../testing/maintenance-harness'

vi.hoisted(() => {
  process.env.METRICS_ENABLED = 'true'
})

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const ago = (ms: number) => new Date(Date.now() - ms)

const { queue, run, stop, emptyQueues, deps } = startMaintenanceHarness()

async function emptyTables() {
  await prisma.$transaction([
    prisma.outboxEvent.deleteMany(),
    prisma.maintenanceRun.deleteMany(),
    prisma.formSubmission.deleteMany(),
    prisma.analyticsVisitor.deleteMany(),
    prisma.authenticationAudit.deleteMany(),
    prisma.user.deleteMany(),
  ])
}

beforeEach(async () => {
  await emptyQueues()
  await emptyTables()
})

afterAll(async () => {
  await emptyTables()
  await stop()
  await prisma.$disconnect()
})

function event(name: string, data: { status?: OutboxEventStatus; age?: number; expiresIn?: number }) {
  const status = data.status ?? 'FAILED'
  const age = data.age ?? 0
  return prisma.outboxEvent.create({
    data: {
      publicId: name,
      type: 'PasswordResetRequested',
      payload: { name: 'Maria', email: 'maria@example.com', token: 'raw-token' },
      status,
      occurredAt: ago(age),
      failedAt: status === 'FAILED' ? ago(age) : null,
      expiresAt: data.expiresIn === undefined ? null : new Date(Date.now() + data.expiresIn),
    },
  })
}

const eventsLeft = async () =>
  (await prisma.outboxEvent.findMany({ orderBy: { publicId: 'asc' } })).map(({ publicId }) => publicId)

const user = (name: string, data: { token?: string; tokenExpiresAt?: Date } = {}) =>
  prisma.user.create({
    data: { name, username: name, email: `${name}@example.com`, cpf: name, passwordHash: `hash-of-${name}`, ...data },
  })

describe('every 5 minutes', () => {
  it('erases expired events with the reset link inside, before they can be sent', async () => {
    await event('expired-waiting', { status: 'PENDING', expiresIn: -1_000 })
    await event('expired-sending', { status: 'SENDING', expiresIn: -1_000 })
    await event('still-valid', { status: 'SENDING', expiresIn: 60_000 })
    await event('never-expires', { status: 'SENDING' })

    await run(QUEUE.JOBS.FIVE_MIN_SWEEP)

    expect(await eventsLeft()).toEqual(['never-expires', 'still-valid'])
    expect(await getMailQueue().getJobCountByTypes('waiting', 'delayed')).toBe(0)
  })
})

describe('every night at 03:00', () => {
  it('audits outbox events older than 14 days without deleting PENDING or SENDING rows', async () => {
    await event('old-failed', { status: 'FAILED', age: 14 * DAY + HOUR })
    await event('old-waiting', { status: 'PENDING', age: 14 * DAY + HOUR })
    await event('old-sending', { status: 'SENDING', age: 14 * DAY + HOUR })
    await event('recent', { status: 'FAILED', age: 14 * DAY - HOUR })

    await run(QUEUE.JOBS.RETENTION_PURGE)

    expect(await eventsLeft()).toEqual(['old-failed', 'old-sending', 'old-waiting', 'recent'])
  })

  it('erases login records after 6 months, and the account they belong to stays', async () => {
    const { id: userId } = await user('maria')
    const login = (id: string, age: number) =>
      prisma.authenticationAudit.create({
        data: { id, status: 'SUCCESS', ipAddress: '203.0.113.7', userId, createdAt: ago(age) },
      })
    await login('older-than-6-months', 184 * DAY + HOUR)
    await login('younger-than-6-months', 184 * DAY - HOUR)
    await login('today', 0)

    await run(QUEUE.JOBS.RETENTION_PURGE)

    const left = await prisma.authenticationAudit.findMany({ orderBy: { createdAt: 'asc' } })
    expect(left.map(({ id }) => id)).toEqual(['younger-than-6-months', 'today'])
    expect(await prisma.user.count()).toBe(1)
  })

  it('clears unused password-reset links once expired, and touches nothing else in the account', async () => {
    const before = {
      expired: await user('expired', { token: 'a', tokenExpiresAt: ago(1_000) }),
      valid: await user('valid', { token: 'b', tokenExpiresAt: new Date(Date.now() + 10 * 60_000) }),
      none: await user('none'),
    }

    await run(QUEUE.JOBS.RETENTION_PURGE)

    const find = (username: string) => prisma.user.findUniqueOrThrow({ where: { username } })
    expect(await find('expired')).toEqual({ ...before.expired, token: null, tokenExpiresAt: null })
    expect(await find('valid')).toEqual(before.valid)
    expect(await find('none')).toEqual(before.none)
  })

  it('erases finished signups after 24 h and dead ones after 30 days, never a waiting one or the form', async () => {
    const form = await prisma.formSubmission.create({
      data: {
        name: 'Maria',
        lastName: 'Souza',
        email: 'maria@example.com',
        decisaoPorCristo: false,
        ipAddress: '203.0.113.7',
        marketingOptIn: true,
        marketingOptInAt: ago(400 * DAY),
      },
    })
    const signup = (publicId: string, status: MarketingConsentStatus, finished?: number) =>
      prisma.marketingConsent.create({
        data: {
          publicId,
          formSubmissionId: form.id,
          email: 'maria@example.com',
          listId: randomUUID(),
          source: 'contact',
          consentTextVersion: 'v1',
          status,
          consentedAt: ago(400 * DAY),
          finishedAt: finished === undefined ? null : ago(finished),
        },
      })
    await signup('delivered-yesterday', 'SUCCEEDED', DAY + HOUR)
    await signup('delivered-today', 'SUCCEEDED', DAY - HOUR)
    await signup('replaced-yesterday', 'SUPERSEDED', DAY + HOUR)
    await signup('dead-long-ago', 'DEAD', 30 * DAY + HOUR)
    await signup('dead-recently', 'DEAD', 30 * DAY - HOUR)
    await signup('still-waiting', 'PENDING')

    await run(QUEUE.JOBS.RETENTION_PURGE)

    const left = await prisma.marketingConsent.findMany({ orderBy: { publicId: 'asc' } })
    expect(left.map(({ publicId }) => publicId)).toEqual(['dead-recently', 'delivered-today', 'still-waiting'])
    expect(await prisma.formSubmission.findMany()).toEqual([form])
  })
})

describe('every night at 04:00', () => {
  it('erases visits after 425 days and visitors idle for 395, keeping a returning visitor', async () => {
    const visit = async (name: string, lastSeen: number, visited: number) => {
      const visitorId = randomUUID()
      const sessionId = randomUUID()
      await prisma.analyticsVisitor.create({
        data: {
          visitorId,
          firstLandingPath: `/${name}`,
          lastSeenAt: ago(lastSeen),
          sessions: {
            create: {
              sessionId,
              startedAt: ago(visited),
              events: { create: { eventType: 'page_view', path: `/${name}`, occurredAt: ago(visited) } },
            },
          },
        },
      })
    }
    await visit('gone', 395 * DAY + HOUR, 395 * DAY + HOUR)
    await visit('returned-today', 0, 425 * DAY + HOUR)
    await visit('recent', 395 * DAY - HOUR, 395 * DAY - HOUR)

    await run(QUEUE.JOBS.ANALYTICS_RETENTION)

    const visitors = await prisma.analyticsVisitor.findMany({ orderBy: { firstLandingPath: 'asc' } })
    expect(visitors.map(({ firstLandingPath }) => firstLandingPath)).toEqual(['/recent', '/returned-today'])
    expect((await prisma.analyticsEvent.findMany()).map(({ path }) => path)).toEqual(['/recent'])
    expect(await prisma.analyticsSession.count()).toBe(1)
  })
})

describe('every night at 05:00', () => {
  it('erases events that failed for good after 7 days, and only those', async () => {
    await event('failed-last-week', { status: 'FAILED', age: 7 * DAY + HOUR })
    await event('failed-recently', { status: 'FAILED', age: 7 * DAY - HOUR })
    await event('old-but-sending', { status: 'SENDING', age: 7 * DAY + HOUR })

    await run(QUEUE.JOBS.FAILED_JOBS_CLEANUP)

    expect(await eventsLeft()).toEqual(['failed-recently', 'old-but-sending'])
  })

  it('erases more than one incremental 500-row batch of failed events in the same run', async () => {
    await prisma.outboxEvent.createMany({
      data: Array.from({ length: 1_200 }, (_, i) => ({
        publicId: `bulk-failed-${i}`,
        type: 'FormVisitorEmailRequested',
        status: 'FAILED' as const,
        payload: {},
        occurredAt: ago(30 * DAY),
        failedAt: ago(10 * DAY),
      })),
    })

    await run(QUEUE.JOBS.FAILED_JOBS_CLEANUP)

    expect(await prisma.outboxEvent.count()).toBe(0)
  })
})

describe('a worker that was off when a cleanup was due', () => {
  const finished = async () => (await prisma.maintenanceRun.findMany()).map(({ phase }) => phase).sort()

  it('runs it when it starts, and not again at the next start', async () => {
    await event('failed-last-month', { status: 'FAILED', age: 30 * DAY })

    await catchUpMissedCleanups(deps, queue)

    await vi.waitFor(async () => expect(await finished()).toHaveLength(6), { timeout: 10_000, interval: 50 })
    expect(await finished()).toEqual([
      'analytics_retention',
      'failed_jobs_cleanup',
      'login_records_purge',
      'marketing_erase_finished',
      'reset_links_cleanup',
      'retention_purge',
    ])
    expect(await eventsLeft()).toEqual([])

    const add = vi.spyOn(queue, 'add')
    await catchUpMissedCleanups(deps, queue)
    expect(add).not.toHaveBeenCalled()
    add.mockRestore()
  })
})

describe('after the cleanups', () => {
  it('each one records when it last finished, without stamping synthetic boot timestamps', async () => {
    const lastSuccess = async (phase: string) =>
      (await getRegistry()?.getSingleMetric('maintenance_phase_last_success_timestamp_seconds')?.get())?.values.find(
        ({ labels }) => labels.phase === phase,
      )?.value ?? 0
    const neverRun = await lastSuccess('analytics_retention')
    const before = Date.now() / 1000

    await run(QUEUE.JOBS.RETENTION_PURGE)

    expect(await lastSuccess('login_records_purge')).toBeGreaterThanOrEqual(before)
    expect(await lastSuccess('analytics_retention')).toBe(neverRun)
  })

  it('no maintenance job is left behind in Redis', async () => {
    for (const job of [QUEUE.JOBS.FIVE_MIN_SWEEP, QUEUE.JOBS.RETENTION_PURGE, QUEUE.JOBS.FAILED_JOBS_CLEANUP]) {
      await run(job)
    }

    expect(await queue.getJobCounts()).toMatchObject({ active: 0, completed: 0, delayed: 0, failed: 0, waiting: 0 })
  })
})
