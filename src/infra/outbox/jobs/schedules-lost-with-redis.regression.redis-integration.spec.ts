/**
 * Regression — a Redis restart silently ended all scheduled work.
 *
 * What broke: the schedules live only in Redis, which here saves nothing to disk,
 * and were written only when a worker started. If Redis restarted under a running
 * worker, the 5-minute sweep, the midnight scan and the daily purges never ran
 * again: lost jobs were never recovered, and nothing said so.
 *
 * Defect: CTCT-SIGNUP-12 (caught during the live test, 2026-12-26).
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { Queue } from 'bullmq'
import Redis from 'ioredis'
import { logger } from '@infra/logger'
import { restoreOnReconnect } from '@infra/redis/connections/restore-on-reconnect'
import type { IMaintenanceJobData } from '@infra/outbox/interfaces/maintenance-job-data.interface'
import { startMaintenanceScheduler } from './maintenance-scheduler'

vi.mock('@infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const connection = new Redis({
  host: process.env.REDIS_HOST ?? 'localhost',
  port: Number(process.env.REDIS_PORT ?? 6379),
  password: process.env.REDIS_PASSWORD || undefined,
  db: Number(process.env.REDIS_DB ?? 0),
  maxRetriesPerRequest: null,
  family: 4,
})
const queue = new Queue<IMaintenanceJobData>('maintenance-reconnect-itest', { connection })

async function loseEverything(): Promise<void> {
  for (const { key } of await queue.getJobSchedulers()) await queue.removeJobScheduler(key)
  await queue.obliterate({ force: true })
}

describe('schedules after Redis restarts under a running worker', () => {
  afterEach(async () => {
    connection.removeAllListeners('ready')
    await loseEverything()
  })

  afterAll(async () => {
    await queue.close()
    await connection.quit()
  })

  it('come back as soon as the connection does', async () => {
    await startMaintenanceScheduler(queue)
    restoreOnReconnect(connection, () => startMaintenanceScheduler(queue))
    await loseEverything()
    expect(await queue.getJobSchedulersCount()).toBe(0)

    connection.disconnect(true)

    await vi.waitFor(async () => expect(await queue.getJobSchedulersCount()).toBe(5), { timeout: 5_000 })
  })

  // Counterweight: reconnecting without losing anything must not pile schedules up.
  it('are not duplicated when nothing was lost', async () => {
    await startMaintenanceScheduler(queue)
    const restored = vi.fn(() => startMaintenanceScheduler(queue))
    restoreOnReconnect(connection, restored)

    connection.disconnect(true)

    await vi.waitFor(() => expect(restored).toHaveBeenCalledTimes(1), { timeout: 5_000 })
    await restored.mock.results[0]?.value
    expect(await queue.getJobSchedulersCount()).toBe(5)
    expect(await queue.getDelayedCount()).toBe(5)
    expect(logger.error).not.toHaveBeenCalled()
  })
})
