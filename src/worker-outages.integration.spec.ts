/**
 * Integration — the real worker process (`src/worker.ts`, all its workers) through a
 * crash, a Redis restart and a database outage. Real Postgres and Redis, reached
 * through proxies that can be cut; e-mails go to a fake server on loopback.
 *
 * The queue waits run 60 times faster (`an-hour-in-a-minute.ts`). The signup worker
 * has the same cases against a fake Constant Contact in marketing-signup.e2e.spec.ts.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { OUTBOX_LOGS } from '@common/messages/constants/logs/outbox'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { env } from '@config/env/index'
import { prisma } from '@infra/database/prisma'
import { getMailQueue } from '@infra/mail/queue/mail-queue'
import type { IOutboxEvent } from '@infra/outbox/repositories/outbox-repository.interface'
import { getMaintenanceQueue } from '@infra/outbox/queue/maintenance-queue'
import { closeOutboxRecoveryQueue, getOutboxRecoveryQueue } from '@infra/outbox/queue/outbox-recovery-queue'
import { closeOutboxDispatchQueue, enqueueOutboxDispatch } from '@infra/outbox/queue/outbox-dispatch-queue'
import { closeAllRedisConnections, getRedisCache } from '@infra/redis/clients/clients'
import { startCuttableProxy } from './testing/cuttable-proxy'
import { startFakeBrevoServer } from './testing/fake-brevo-server'

const MARIA = 'maria@example.com'
/** Intervalo acelerado para disparar ciclos de recuperação durante os testes de falha. */
const RECOVERY_TRIGGER_MS = 1_000

let brevo: Awaited<ReturnType<typeof startFakeBrevoServer>>
let redis: Awaited<ReturnType<typeof startCuttableProxy>>
let database: Awaited<ReturnType<typeof startCuttableProxy>>
let running: ChildProcess[] = []

async function startWorker(): Promise<ChildProcess> {
  const url = new URL(env.DATABASE_URL)
  url.host = `127.0.0.1:${database.port}`
  const worker = spawn(
    process.execPath,
    ['--import', 'tsx', '--import', './src/testing/an-hour-in-a-minute.ts', 'src/worker.ts'],
    {
      stdio: ['ignore', 'pipe', 'inherit'],
      env: {
        ...process.env,
        LOG_LEVEL: 'info',
        DATABASE_URL: url.href,
        DATABASE_URL_LOCAL: url.href,
        REDIS_HOST: '127.0.0.1',
        REDIS_PORT: String(redis.port),
        BREVO_API_BASE_URL: `http://127.0.0.1:${brevo.port}`,
        BREVO_TIMEOUT_MS: '15000',
        CLOUDFLARE_EMAIL_NOTIFY_URL: `http://127.0.0.1:${brevo.port}/send`,
        CLOUDFLARE_EMAIL_NOTIFY_SECRET: 'worker-outage-test-secret',
        SMTP_CIRCUIT_BREAKER_ENABLED: 'false',
      },
    },
  )
  running.push(worker)
  let log = ''
  worker.stdout.on('data', (chunk: Buffer) => (log += chunk.toString()))
  await until(() => {
    expect(log).toContain(OUTBOX_LOGS.SCHEDULER_CONFIGURED)
  })
  return worker
}

const until = (check: () => unknown, timeout = 20_000) => vi.waitFor(check, { timeout, interval: 50 })
const isAlive = (worker: ChildProcess) => worker.exitCode === null && worker.signalCode === null
const sentToMaria = () => brevo.accepted.filter((to) => to.includes(MARIA)).length
const eventsLeft = () => prisma.outboxEvent.count()

const newForm = () =>
  prisma.outboxEvent.create({
    data: {
      type: 'FormSubmissionCreated',
      payload: { name: 'Maria', lastName: 'Souza', email: MARIA, decisaoPorCristo: false },
    },
  })

/** What the API does after saving the form. */
async function submitForm(): Promise<void> {
  await enqueueOutboxDispatch((await newForm()) as unknown as IOutboxEvent)
}

const sweep = () => getOutboxRecoveryQueue().add(QUEUE.JOBS.OUTBOX_RECOVERY, {})

async function untilDeliveredBySweeps(): Promise<void> {
  await sweep()
  const timer = setInterval(() => void sweep(), RECOVERY_TRIGGER_MS)
  try {
    await until(async () => expect(await eventsLeft()).toBe(0), 30_000)
  } finally {
    clearInterval(timer)
  }
}

beforeAll(async () => {
  brevo = await startFakeBrevoServer()
  redis = await startCuttableProxy({ host: env.REDIS_HOST, port: env.REDIS_PORT })
  const { hostname, port } = new URL(env.DATABASE_URL)
  database = await startCuttableProxy({ host: hostname, port: Number(port || 5432) })
})

beforeEach(async () => {
  await getRedisCache().flushdb()
  await prisma.outboxEvent.deleteMany()
  brevo.accepted.length = 0
})

afterEach(async () => {
  brevo.release()
  redis.restore()
  database.restore()
  const alive = running.filter(isAlive)
  running = []
  await Promise.all(
    alive.map(async (worker) => {
      worker.kill('SIGKILL')
      await once(worker, 'exit')
    }),
  )
})

afterAll(async () => {
  brevo.stop()
  redis.stop()
  database.stop()
  await getRedisCache().flushdb()
  await prisma.outboxEvent.deleteMany()
  await closeOutboxDispatchQueue()
  await closeOutboxRecoveryQueue()
  await getMaintenanceQueue().close()
  await getMailQueue().close()
  await closeAllRedisConnections()
  await prisma.$disconnect()
})

describe('the worker process', { timeout: 60_000 }, () => {
  it('sends the e-mail of a new form at once and erases its event', async () => {
    await startWorker()

    await submitForm()

    await until(async () => expect(await eventsLeft()).toBe(0))
    expect(sentToMaria()).toBe(1)
  })

  it('killed while sending: the next worker sends the message', async () => {
    const first = await startWorker()
    brevo.hold()
    await submitForm()
    await until(() => expect(brevo.held.length).toBeGreaterThan(0))
    first.kill('SIGKILL')
    await once(first, 'exit')
    brevo.dropHeld()
    expect(sentToMaria()).toBe(0)

    await startWorker()
    await untilDeliveredBySweeps()

    expect(sentToMaria()).toBe(1)
  })

  it('asked to stop while sending: finishes the message first, then ends without error', async () => {
    const worker = await startWorker()
    brevo.hold()
    await submitForm()
    await until(() => expect(brevo.held.length).toBeGreaterThan(0))

    worker.kill('SIGTERM')
    const ended = once(worker, 'exit')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(isAlive(worker)).toBe(true)
    brevo.release()

    expect(await ended).toEqual([0, null])
    expect(sentToMaria()).toBe(1)
    expect(await eventsLeft()).toBe(0)
  })

  it('Redis restarts empty: the same process puts the schedules back and delivers what waited', async () => {
    const worker = await startWorker()
    const schedules = async () => (await getMaintenanceQueue().getJobSchedulers()).map(({ key }) => key).sort()
    const before = await schedules()

    redis.cut()
    await getRedisCache().flushdb()
    await newForm()
    expect(await schedules()).toEqual([])
    redis.restore()

    await until(async () => expect(await schedules()).toEqual(before))
    expect(before).toHaveLength(4)
    await untilDeliveredBySweeps()
    expect(sentToMaria()).toBe(1)
    expect(isAlive(worker)).toBe(true)
  })

  it('the database goes away: the same process survives and delivers once it is back', async () => {
    const worker = await startWorker()
    await newForm()
    database.cut()
    await sweep()
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    expect(isAlive(worker)).toBe(true)
    expect(sentToMaria()).toBe(0)

    database.restore()
    await untilDeliveredBySweeps()

    expect(sentToMaria()).toBe(1)
    expect(isAlive(worker)).toBe(true)
  })
})
