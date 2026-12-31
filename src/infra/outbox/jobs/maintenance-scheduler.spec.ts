import { vi, describe, it, expect, beforeEach } from 'vitest'

vi.mock('@infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const mockGetMaintenanceQueue = vi.fn()

vi.mock('@infra/outbox/queue/maintenance-queue', () => ({
  getMaintenanceQueue: () => mockGetMaintenanceQueue(),
}))

import { startMaintenanceScheduler } from './maintenance-scheduler'
import { logger } from '@infra/logger'
import { OUTBOX_LOGS } from '@common/messages/constants/logs/outbox'
import { CRON_SCHEDULES } from '@common/messages/constants/cron/cron'
import { QUEUE } from '@common/messages/constants/queue/queue'
import type { Queue } from 'bullmq'
import type { IMaintenanceJobData } from '@infra/outbox/interfaces/maintenance-job-data.interface'

type UpsertCall = [string, { pattern?: string; tz?: string }, { name?: string; data?: IMaintenanceJobData } | undefined]

function makeQueue() {
  return {
    upsertJobScheduler: vi.fn().mockResolvedValue(undefined),
    removeJobScheduler: vi.fn().mockResolvedValue(true),
  } as unknown as Queue<IMaintenanceJobData>
}

function upsertCalls(queue: Queue<IMaintenanceJobData>): UpsertCall[] {
  return vi.mocked(queue.upsertJobScheduler).mock.calls as unknown as UpsertCall[]
}

describe('startMaintenanceScheduler (UTC explicit, without midnight-scan)', () => {
  let queue: ReturnType<typeof makeQueue>

  beforeEach(() => {
    vi.clearAllMocks()
    queue = makeQueue()
  })

  it('registra exatamente os quatro agendadores ativos em UTC e remove o legado midnight-scan', async () => {
    await startMaintenanceScheduler(queue)

    expect(queue.removeJobScheduler).toHaveBeenCalledWith(QUEUE.SCHEDULER_IDS.MIDNIGHT_SCAN)
    expect(upsertCalls(queue).map(([id, opts, template]) => [id, opts.pattern, opts.tz, template?.name])).toEqual([
      [QUEUE.SCHEDULER_IDS.FIVE_MIN_SWEEP, CRON_SCHEDULES.EVERY_FIVE_MINUTES, 'UTC', QUEUE.JOBS.FIVE_MIN_SWEEP],
      [QUEUE.SCHEDULER_IDS.RETENTION_PURGE, CRON_SCHEDULES.RETENTION_PURGE_UTC, 'UTC', QUEUE.JOBS.RETENTION_PURGE],
      [
        QUEUE.SCHEDULER_IDS.ANALYTICS_RETENTION,
        CRON_SCHEDULES.ANALYTICS_RETENTION_UTC,
        'UTC',
        QUEUE.JOBS.ANALYTICS_RETENTION,
      ],
      [
        QUEUE.SCHEDULER_IDS.FAILED_JOBS_CLEANUP,
        CRON_SCHEDULES.FAILED_JOBS_CLEANUP_UTC,
        'UTC',
        QUEUE.JOBS.FAILED_JOBS_CLEANUP,
      ],
    ])
  })

  it('loga a configuração concluída', async () => {
    await startMaintenanceScheduler(queue)
    expect(logger.info).toHaveBeenCalledWith(OUTBOX_LOGS.SCHEDULER_CONFIGURED)
  })

  it('mantém as retenções diárias às 06h, 07h e 08h UTC (03h, 04h e 05h BRT)', async () => {
    await startMaintenanceScheduler(queue)
    const patternsById = new Map(upsertCalls(queue).map(([id, opts]) => [id, opts.pattern]))

    expect(patternsById.get(QUEUE.SCHEDULER_IDS.RETENTION_PURGE)).toBe('0 0 6 * * *')
    expect(patternsById.get(QUEUE.SCHEDULER_IDS.ANALYTICS_RETENTION)).toBe('0 0 7 * * *')
    expect(patternsById.get(QUEUE.SCHEDULER_IDS.FAILED_JOBS_CLEANUP)).toBe('0 0 8 * * *')
  })

  it('carimba o id do agendador no payload do job e é idempotente em múltiplas chamadas', async () => {
    await startMaintenanceScheduler(queue)
    await startMaintenanceScheduler(queue)

    const ids = upsertCalls(queue).map(([id]) => id)
    expect(ids).toHaveLength(8)
    expect(new Set(ids).size).toBe(4)

    for (const [schedulerId, , template] of upsertCalls(queue)) {
      expect(template?.data).toEqual({ schedulerId })
    }
  })

  it('propaga a falha do upsert em vez de anunciar agendadores que não existem', async () => {
    const upsertError = new Error('redis indisponível')
    queue.upsertJobScheduler = vi.fn().mockRejectedValue(upsertError)

    await expect(startMaintenanceScheduler(queue)).rejects.toThrow(upsertError)
    expect(logger.info).not.toHaveBeenCalledWith(OUTBOX_LOGS.SCHEDULER_CONFIGURED)
  })

  it('usa a fila de manutenção compartilhada quando nenhuma é injetada', async () => {
    mockGetMaintenanceQueue.mockReturnValue(queue)

    await startMaintenanceScheduler()

    expect(mockGetMaintenanceQueue).toHaveBeenCalledOnce()
    expect(queue.upsertJobScheduler).toHaveBeenCalledTimes(4)
  })
})
