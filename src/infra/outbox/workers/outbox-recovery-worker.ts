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
  OutboxQueueInspector,
  OutboxRecoveryCursorStore,
  OutboxRecoveryPacing,
  OutboxRecoveryService,
  RecoveryClass,
} from '@infra/outbox/jobs/outbox-recovery'
import { OutboxRecoveryJobData } from '@infra/outbox/queue/outbox-recovery-queue'
import { logger } from '@infra/logger'

const LIVE_JOB_STATES = new Set(['waiting', 'active', 'delayed', 'prioritized', 'waiting-children'])
const CURSOR_TTL_SECONDS = 300

async function inspectMailQueueSnapshot() {
  try {
    const mailQueue = getMailQueue()
    const [counts, isPaused, readyJobs] = await Promise.all([
      mailQueue.getJobCounts('waiting', 'prioritized'),
      mailQueue.isPaused(),
      mailQueue.getJobs(['waiting', 'prioritized'], 0, 0, true),
    ])
    const waitingCount = counts.waiting + counts.prioritized
    const oldestTs = readyJobs[0]?.timestamp
    const oldestReadyAgeMs = oldestTs ? Math.max(0, Date.now() - oldestTs) : 0
    return { waitingCount, oldestReadyAgeMs, isPaused, healthy: true }
  } catch (err) {
    logger.warn({ err }, 'Leitura inconclusiva da Mail Queue durante recuperação da outbox')
    return { waitingCount: 0, oldestReadyAgeMs: 0, isPaused: false, healthy: false }
  }
}

async function inspectLiveJob(publicId: string): Promise<'live' | 'absent' | 'unknown'> {
  try {
    const [mailJob, dispatchJob] = await Promise.all([
      getMailQueue().getJob(publicId),
      getOutboxDispatchQueue().getJob(publicId),
    ])
    for (const job of [mailJob, dispatchJob]) {
      if (job && LIVE_JOB_STATES.has(await job.getState())) return 'live'
    }
    return 'absent'
  } catch {
    return 'unknown'
  }
}

async function inspectIdempotency(
  redis: ReturnType<typeof getRedisCache>,
  publicId: string,
): Promise<'completed' | 'processing' | 'none' | 'unknown'> {
  try {
    const val = await redis.get(`${REDIS_CONSTANTS.KEYS.IDEMPOTENCY_EMAIL_PREFIX}${publicId}`)
    if (val === 'completed' || val === 'processing') return val
    return 'none'
  } catch {
    return 'unknown'
  }
}

function makeLiveQueueInspector(): OutboxQueueInspector {
  const redis = getRedisCache()
  return {
    inspectMailQueue: inspectMailQueueSnapshot,
    hasLiveJob: inspectLiveJob,
    getIdempotencyStatus: (publicId) => inspectIdempotency(redis, publicId),
  }
}

function makeRedisPacing(): OutboxRecoveryPacing {
  const redis = getRedisCache()
  return {
    async tryAcquireSlot(ttlMs: number) {
      try {
        const res = await redis.set(OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_RECOVERY_ADMISSION, '1', 'PX', ttlMs, 'NX')
        return res === 'OK' ? 'acquired' : 'busy'
      } catch {
        return 'error'
      }
    },
    sleep(ms: number) {
      return new Promise((resolve) => setTimeout(resolve, ms))
    },
  }
}

function makeRedisCursorStore(): OutboxRecoveryCursorStore {
  const redis = getRedisCache()
  const keyFor = (cls: RecoveryClass) =>
    cls === 'pending'
      ? OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_RECOVERY_PENDING_CURSOR
      : OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_RECOVERY_STUCK_CURSOR

  return {
    async get(cls) {
      try {
        const val = await redis.get(keyFor(cls))
        const parsed = val ? Number(val) : Number.NaN
        return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
      } catch {
        return undefined
      }
    },
    async set(cls, lastId) {
      try {
        if (lastId === undefined) await redis.del(keyFor(cls))
        else await redis.set(keyFor(cls), String(lastId), 'EX', CURSOR_TTL_SECONDS)
      } catch {
        // Losing the cursor only affects ordering, never correctness.
      }
    },
  }
}

export function startOutboxRecoveryWorker(
  outboxRepository: IOutboxRepository,
  processor: OutboxProcessor,
): Worker<OutboxRecoveryJobData> {
  const workerConnection = createWorkerConnection()
  attachRedisLogger(workerConnection, 'OutboxRecoveryWorker')

  const service = new OutboxRecoveryService({
    outboxRepository,
    processor,
    channelControl: new PrismaMailChannelControlRepository(),
    queueInspector: makeLiveQueueInspector(),
    pacing: makeRedisPacing(),
    cursorStore: makeRedisCursorStore(),
  })

  const worker = new Worker<OutboxRecoveryJobData>(
    QUEUE.NAMES.OUTBOX_RECOVERY,
    async () => {
      await service.runCycle()
    },
    {
      connection: workerConnection,
      concurrency: WORKER_CONSTANTS.OUTBOX_RECOVERY.CONCURRENCY_LIMIT,
      lockDuration: WORKER_CONSTANTS.OUTBOX_RECOVERY.LOCK_DURATION_MS,
      stalledInterval: WORKER_CONSTANTS.OUTBOX_RECOVERY.STALLED_INTERVAL_MS,
    },
  )

  logWorkerErrors(worker, 'OutboxRecoveryWorker')
  logger.info('Worker dedicado de recuperação da Outbox iniciado.')
  return worker
}
