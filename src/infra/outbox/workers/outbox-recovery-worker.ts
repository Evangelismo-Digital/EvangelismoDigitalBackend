import { Worker } from 'bullmq'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { REDIS_CONSTANTS } from '@common/messages/constants/redis/redis'
import { WORKER_CONSTANTS } from '@common/messages/constants/workers/workers'
import { createWorkerConnection, getRedisCache } from '@infra/redis/clients/clients'
import { attachRedisLogger } from '@infra/redis/connections/redis-bullMQ-connection'
import { logWorkerErrors } from '@infra/redis/connections/log-worker-errors'
import { getMailQueue } from '@infra/mail/queue/mail-queue'
import { getOutboxDispatchQueue } from '@infra/outbox/queue/outbox-dispatch-queue'
import { IOutboxRepository } from '@infra/outbox/repositories/outbox-repository.interface'
import { PrismaMailChannelControlRepository } from '@infra/mail/repositories/prisma-mail-channel-control.repository'
import { OutboxProcessor } from '@infra/outbox/jobs/outbox-processor'
import {
  type OutboxRecoveryCursorStore,
  type OutboxRecoveryPacing,
  OutboxRecoveryService,
} from '@infra/outbox/jobs/outbox-recovery'
import type { RecoveryCursorKey } from '@infra/outbox/jobs/outbox-recovery-candidates'
import { OutboxRecoveryJobData } from '@infra/outbox/queue/outbox-recovery-queue'
import { logger } from '@infra/logger'

const LIVE_JOB_STATES = new Set(['waiting', 'active', 'delayed', 'prioritized', 'waiting-children'])
const CURSOR_TTL_SECONDS = 300

async function inspectMailQueue() {
  const mailQueue = getMailQueue()
  const [counts, isPaused, readyJobs] = await Promise.all([
    mailQueue.getJobCounts('waiting', 'prioritized'),
    mailQueue.isPaused(),
    mailQueue.getJobs(['waiting', 'prioritized'], 0, 0, true),
  ])
  const oldestTs = readyJobs[0]?.timestamp
  return {
    waitingCount: counts.waiting + counts.prioritized,
    oldestReadyAgeMs: oldestTs ? Math.max(0, Date.now() - oldestTs) : 0,
    isPaused,
  }
}

async function hasLiveJob(publicId: string): Promise<boolean> {
  const jobs = await Promise.all([getMailQueue().getJob(publicId), getOutboxDispatchQueue().getJob(publicId)])
  for (const job of jobs) {
    if (job && LIVE_JOB_STATES.has(await job.getState())) return true
  }
  return false
}

async function getSendStatus(publicId: string): Promise<'completed' | 'processing' | 'none'> {
  const status = await getRedisCache().get(`${REDIS_CONSTANTS.KEYS.IDEMPOTENCY_EMAIL_PREFIX}${publicId}`)
  return status === 'completed' || status === 'processing' ? status : 'none'
}

const pacing: OutboxRecoveryPacing = {
  async tryAcquireSlot(ttlMs) {
    const key = OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_RECOVERY_ADMISSION
    return (await getRedisCache().set(key, '1', 'PX', ttlMs, 'NX')) === 'OK'
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

const cursorKey = (key: RecoveryCursorKey) => `${OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_RECOVERY_CURSOR_PREFIX}${key}`

const cursorStore: OutboxRecoveryCursorStore = {
  async get(key) {
    try {
      const lastId = Number(await getRedisCache().get(cursorKey(key)))
      return Number.isInteger(lastId) && lastId > 0 ? lastId : undefined
    } catch {
      return undefined
    }
  },
  async set(key, lastId) {
    try {
      if (lastId === undefined) await getRedisCache().del(cursorKey(key))
      else await getRedisCache().set(cursorKey(key), String(lastId), 'EX', CURSOR_TTL_SECONDS)
    } catch {
      // Losing the cursor only affects ordering, never correctness.
    }
  },
}

function makeRecoveryService(outboxRepository: IOutboxRepository, processor: OutboxProcessor): OutboxRecoveryService {
  return new OutboxRecoveryService({
    outboxRepository,
    processor,
    channelControl: new PrismaMailChannelControlRepository(),
    queueInspector: { inspectMailQueue, hasLiveJob, getSendStatus },
    pacing,
    cursorStore,
  })
}

export function startOutboxRecoveryWorker(
  outboxRepository: IOutboxRepository,
  processor: OutboxProcessor,
): Worker<OutboxRecoveryJobData> {
  const workerConnection = createWorkerConnection()
  attachRedisLogger(workerConnection, 'OutboxRecoveryWorker')

  const service = makeRecoveryService(outboxRepository, processor)
  const shutdown = new AbortController()

  const worker = new Worker<OutboxRecoveryJobData>(
    QUEUE.NAMES.OUTBOX_RECOVERY,
    async () => {
      await service.runCycle(shutdown.signal)
    },
    {
      connection: workerConnection,
      concurrency: WORKER_CONSTANTS.OUTBOX_RECOVERY.CONCURRENCY_LIMIT,
      lockDuration: WORKER_CONSTANTS.OUTBOX_RECOVERY.LOCK_DURATION_MS,
      stalledInterval: WORKER_CONSTANTS.OUTBOX_RECOVERY.STALLED_INTERVAL_MS,
    },
  )

  logWorkerErrors(worker, 'OutboxRecoveryWorker')
  // A cycle can take 27 s, longer than the process has to shut down: it stops at the next e-mail.
  worker.on('closing', () => {
    shutdown.abort()
  })
  logger.info('Worker dedicado de recuperação da Outbox iniciado.')
  return worker
}
