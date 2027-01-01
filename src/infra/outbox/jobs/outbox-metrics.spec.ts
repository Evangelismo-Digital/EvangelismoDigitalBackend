import { vi, describe, it, expect, beforeEach } from 'vitest'

// 1. Habilita métricas: o registry lê env de '@config/env/index'. Mantemos os demais
//    campos que o OutboxProcessor / dispatch strategies consomem transitivamente.
vi.mock('@config/env/index', () => ({
  env: {
    METRICS_ENABLED: true,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'http://localhost',
    REDIS_HOST: 'localhost',
    REDIS_PORT: 6379,
    APP_NAME: 'Test',
    APP_PORT: 3000,
    JWT_SECRET: 'x'.repeat(60),
    FRONTEND_URL: 'http://localhost:5173',
    HASH_SALT_ROUNDS: 12,
    SMTP_EMAIL: 'test@example.com',
    SMTP_PASSWORD: 'test',
    SMTP_PORT: 465,
    SMTP_HOST: 'smtp.test.com',
    SMTP_SECURE: true,
    EMAIL_ASSETS_BASE_URL: 'https://evangelismo-digital-sage.vercel.app',
    ADMIN_EMAIL: 'admin@example.com',
    SENTRY_DSN: '',
  },
}))

vi.mock('@infra/logger', () => {
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(),
  }
  logger.child.mockReturnValue(logger)
  return { logger }
})

const mockAcquire = vi.fn()
const mockRenew = vi.fn()
const mockRelease = vi.fn()

vi.mock('@infra/distributed-lock/distributed-lock', () => ({
  DistributedLock: {
    acquire: (...args: unknown[]) => mockAcquire(...args),
    renew: (...args: unknown[]) => mockRenew(...args),
    release: (...args: unknown[]) => mockRelease(...args),
  },
}))

vi.mock('@infra/sentry/capture', () => ({
  captureError: vi.fn(),
}))

// Evita instanciar o PrismaClient real ao importar os módulos de job (que puxam
// o PrismaOutboxRepository); os testes sempre injetam stubs.
vi.mock('@infra/database/prisma', () => ({ prisma: {} }))

// ioredis mockado para OutboxSignal.publishNewItem — status 'ready' evita o connect().
const mockPublish = vi.fn()
vi.mock('ioredis', () => {
  const RedisMock = vi.fn().mockImplementation(function () {
    return {
      status: 'ready',
      publish: mockPublish,
      on: vi.fn(),
      connect: vi.fn().mockResolvedValue(undefined),
      quit: vi.fn().mockResolvedValue('OK'),
    }
  })
  return { default: RedisMock, Redis: RedisMock }
})

// Imports reais após os mocks
import type { Metric } from 'prom-client'
import type { Job } from 'bullmq'
import { OutboxMaintenance } from './outbox-maintenance'
import { AnalyticsRetention } from './analytics-retention'
import { createMaintenanceJobProcessor } from './maintenance-worker'
import { QUEUE } from '@common/messages/constants/queue/queue'
import type { IMaintenanceJobData } from '@infra/outbox/interfaces/maintenance-job-data.interface'
import { OutboxSignal } from '@infra/outbox/events/outbox-signal'
import { InMemoryOutboxRepository } from '@infra/outbox/repositories/in-memory-outbox.repository'
import { IOutboxEvent, IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { isOk, ok } from '@common/utils/result'
import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { getRegistry } from '@infra/metrics'
import {
  collectMetricsOutboxCronRuns,
  collectMetricsOutboxMaintenanceDeleted,
  collectMetricsOutboxSignalPublished,
  collectMetricsOutboxSignalPublishFailed,
} from '@infra/metrics/outbox-metrics'

async function metricValue(metric: Metric | null, labels: Record<string, string> = {}): Promise<number> {
  if (!metric) return 0
  const data = await (
    metric as unknown as {
      get: () => Promise<{ values: Array<{ value: number; labels: Record<string, string> }> }>
    }
  ).get()
  const match = data.values.find((v) => Object.entries(labels).every(([k, val]) => v.labels[k] === val))
  return match?.value ?? 0
}

async function createEvent(repository: InMemoryOutboxRepository): Promise<IOutboxEvent> {
  const created = await repository.create({
    status: IOutboxEventStatus.PENDING,
    type: 'FormVisitorEmailRequested',
    payload: { name: 'João', email: 'joao@test.com', decisaoPorCristo: false },
  })
  if (!isOk(created)) throw new Error('setup: falha ao criar evento')
  return repository.items[repository.items.length - 1]
}

describe('Outbox metrics instrumentation', () => {
  let repository: InMemoryOutboxRepository

  beforeEach(() => {
    vi.clearAllMocks()
    getRegistry()?.resetMetrics()

    repository = new InMemoryOutboxRepository()

    mockAcquire.mockResolvedValue('lock-token')
    mockRenew.mockResolvedValue(true)
    mockRelease.mockResolvedValue(true)
  })

  describe('OutboxSignal.publishNewItem', () => {
    const event = { publicId: 'evt-1' } as unknown as IOutboxEvent

    it('counts a published signal when the publish succeeds', async () => {
      mockPublish.mockResolvedValueOnce(1)

      await OutboxSignal.publishNewItem('evt-1', event)

      expect(await metricValue(collectMetricsOutboxSignalPublished)).toBe(1)
      expect(await metricValue(collectMetricsOutboxSignalPublishFailed)).toBe(0)
    })

    it('counts a publish failure when the publish throws', async () => {
      mockPublish.mockRejectedValueOnce(new Error('redis down'))

      await OutboxSignal.publishNewItem('evt-1', event)

      expect(await metricValue(collectMetricsOutboxSignalPublishFailed)).toBe(1)
      expect(await metricValue(collectMetricsOutboxSignalPublished)).toBe(0)
    })
  })

  describe('OutboxMaintenance', () => {
    it('counts expiry-sweep deletions by the number of events removed', async () => {
      const maintenance = new OutboxMaintenance(repository)
      const past = new Date(Date.now() - 1000)
      for (let i = 0; i < 2; i++) {
        const event = await createEvent(repository)
        event.expiresAt = past
      }

      await maintenance.sweepExpiredEvents()

      expect(await metricValue(collectMetricsOutboxMaintenanceDeleted, { operation: 'expiry_sweep' })).toBe(2)
    })

    it('audits old valid rows in purgeOldEvents without deleting PENDING/SENDING events', async () => {
      const maintenance = new OutboxMaintenance(repository)
      const old = new Date(Date.now() - (OUTBOX_CONSTANTS.RETENTION.DAYS + 1) * 24 * 60 * 60 * 1000)
      for (let i = 0; i < 4; i++) {
        const event = await createEvent(repository)
        event.occurredAt = old
      }

      await maintenance.purgeOldEvents()

      expect(repository.items).toHaveLength(4)
      expect(await metricValue(collectMetricsOutboxMaintenanceDeleted, { operation: 'retention_purge' })).toBe(0)
    })

    it('counts failed-purge deletions by the number of events removed', async () => {
      const maintenance = new OutboxMaintenance(repository)
      const old = new Date(Date.now() - (OUTBOX_CONSTANTS.RETENTION.FAILED_DAYS + 1) * 24 * 60 * 60 * 1000)
      for (let i = 0; i < 3; i++) {
        const event = await createEvent(repository)
        event.status = IOutboxEventStatus.FAILED
        event.occurredAt = old
      }

      await maintenance.purgeFailedEvents()

      expect(await metricValue(collectMetricsOutboxMaintenanceDeleted, { operation: 'failed_purge' })).toBe(3)
    })
  })

  /**
   * Os rótulos de `phase` são contrato com os painéis do Grafana: eles
   * sobreviveram à migração do node-cron para os Job Schedulers do BullMQ. A
   * asserção é por rótulo, não só no contador, porque é o rótulo que quebra o
   * painel quando alguém o renomeia.
   */
  describe('maintenance job processor', () => {
    it('counts each maintenance phase when its job runs, preserving the Grafana phase labels', async () => {
      const stubMaintenance = {
        sweepExpiredEvents: vi.fn().mockResolvedValue({ completed: true }),
        purgeOldEvents: vi.fn().mockResolvedValue({ completed: true }),
        purgeFailedEvents: vi.fn().mockResolvedValue({ completed: true }),
      } as unknown as OutboxMaintenance
      const stubAnalyticsRetention = {
        purgeExpiredData: vi.fn().mockResolvedValue({ completed: true }),
      } as unknown as AnalyticsRetention

      const process = createMaintenanceJobProcessor({
        runs: { recordCompletion: vi.fn().mockResolvedValue(ok(undefined)), lastCompletions: vi.fn() },
        maintenance: stubMaintenance,
        analyticsRetention: stubAnalyticsRetention,
        loginData: {
          eraseOldLoginRecords: vi.fn().mockResolvedValue({ completed: true }),
          clearExpiredResetLinks: vi.fn().mockResolvedValue(undefined),
        },
      })

      const job = (name: string) =>
        ({
          id: `job-${name}`,
          name,
          data: {},
          attemptsMade: 0,
          opts: { attempts: 3 },
        }) as unknown as Job<IMaintenanceJobData>

      await process(job(QUEUE.JOBS.FIVE_MIN_SWEEP))
      await process(job(QUEUE.JOBS.RETENTION_PURGE))
      await process(job(QUEUE.JOBS.ANALYTICS_RETENTION))
      await process(job(QUEUE.JOBS.FAILED_JOBS_CLEANUP))

      expect(await metricValue(collectMetricsOutboxCronRuns, { phase: 'five_min_sweep' })).toBe(1)
      expect(await metricValue(collectMetricsOutboxCronRuns, { phase: 'retention_purge' })).toBe(1)
      expect(await metricValue(collectMetricsOutboxCronRuns, { phase: 'login_records_purge' })).toBe(1)
      expect(await metricValue(collectMetricsOutboxCronRuns, { phase: 'reset_links_cleanup' })).toBe(1)
      expect(await metricValue(collectMetricsOutboxCronRuns, { phase: 'analytics_retention' })).toBe(1)
      expect(await metricValue(collectMetricsOutboxCronRuns, { phase: 'failed_jobs_cleanup' })).toBe(1)
    })
  })

  /** `increase()` cannot see the first event of a series that is born at 1. */
  it.each([
    [
      'outbox_events_marked_as_terminal_fail_total',
      'reason',
      ['PROVIDER_PERMANENT', 'PAYLOAD_INVALID', 'TRANSIENT_EXHAUSTED'],
    ],
    ['outbox_events_expired_total', 'reason', ['too_late', 'channel_paused']],
    ['emails_failed_total', 'error_type', ['provider', 'no_answer']],
  ])('%s starts at 0 for every %s an alert watches', async (name, label, values) => {
    vi.resetModules()
    const { getRegistry: freshRegistry } = await import('../../metrics/index.js')
    await import('../../metrics/outbox-metrics.js')
    await import('../../metrics/email-metrics.js')

    const series = (await freshRegistry()?.getSingleMetric(name)?.get())?.values

    expect(series?.map((one) => [(one.labels as Record<string, unknown>)[label], one.value])).toEqual(
      values.map((value) => [value, 0]),
    )
  })
})
