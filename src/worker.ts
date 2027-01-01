import { initSentry } from '@infra/sentry/init'

// Initialize Sentry at process startup
initSentry()

import { startMaintenanceScheduler } from '@infra/outbox/jobs/maintenance-scheduler'
import { catchUpMissedCleanups } from '@infra/outbox/jobs/maintenance-catch-up'
import { startMaintenanceWorker } from '@infra/outbox/jobs/maintenance-worker'
import { getMaintenanceQueue } from '@infra/outbox/queue/maintenance-queue'
import { startOutboxRecoveryScheduler } from '@infra/outbox/jobs/outbox-recovery-scheduler'
import { startOutboxRecoveryWorker } from '@infra/outbox/workers/outbox-recovery-worker'
import { getOutboxRecoveryQueue, closeOutboxRecoveryQueue } from '@infra/outbox/queue/outbox-recovery-queue'
import { OutboxProcessor } from '@infra/outbox/jobs/outbox-processor'
import { makeMaintenanceDeps } from '@infra/outbox/factories/make-maintenance-deps'
import { makeOutboxDispatchStrategyRegistry } from '@infra/outbox/jobs/make-outbox-dispatch-registry'
import { logger } from '@infra/logger'
import { captureError } from '@infra/sentry/capture'
import { closeAllRedisConnections, getRedisForQueue } from '@infra/redis/clients/clients'
import { restoreOnReconnect } from '@infra/redis/connections/restore-on-reconnect'
import { startMailWorker } from '@infra/mail/workers/mail-worker'
import { startOutboxDispatchWorker } from '@infra/outbox/workers/outbox-dispatch-worker'
import { getOutboxDispatchQueue, closeOutboxDispatchQueue } from '@infra/outbox/queue/outbox-dispatch-queue'
import { makeOutboxRepository } from '@infra/outbox/factories/make-outbox-repository'
import type { IOutboxRepository } from '@infra/outbox/repositories/outbox-repository.interface'
import { Worker } from 'bullmq'
import { crashShutdown } from '@infra/shutdown/crash-shutdown'
import closeWithGrace from 'close-with-grace'
import { env } from '@config/env/index'
import { getMailQueue } from '@infra/mail/queue/mail-queue'
import { registerQueue, unregisterQueue } from '@infra/metrics/bullmq-metrics'
import { QUEUE } from '@common/messages/constants/queue/queue'
import { startMetricsServer, stopMetricsServer } from './metrics-server'
import {
  makeMarketingSignupRuntime,
  type MarketingSignupRuntime,
} from '@modules/marketing/factories/make-marketing-signup-runtime'
import { startMarketingSignupWorker } from '@modules/marketing/jobs/marketing-signup-worker'
import {
  getMarketingSignupQueue,
  closeMarketingSignupQueue,
  applyMarketingQueueLimits,
  holdMarketingQueue,
} from '@modules/marketing/jobs/marketing-signup-queue'
import { publishMarketingQueueState } from '@infra/metrics/marketing-metrics'
import { reportConstantContactConfig } from '@infra/providers/constant-contact/constant-contact-config'

let worker: Worker | null = null
let outboxDispatchWorker: Worker | null = null
let outboxRecoveryWorker: Worker | null = null
let maintenanceWorker: Worker | null = null
let marketingSignupWorker: Worker | null = null
let marketing: MarketingSignupRuntime | null = null

/**
 * [ESCALABILIDADE HORIZONTAL]
 * A manutenção agendada e o despacho de outbox são totalmente seguros com N pods:
 * - A fila `outbox-dispatch-queue` substitui o Pub/Sub, garantindo entrega point-to-point
 *   a apenas 1 pod por evento, além de durabilidade se todos os workers estiverem fora.
 * - O CAS otimista `claim()` no PostgreSQL impede corrida entre a varredura e o despacho em tempo real.
 * - Os agendamentos vivem no Redis via Job Schedulers do BullMQ: 1 job por tique para todo o cluster.
 */
async function startMaintenance(
  outboxRepository: IOutboxRepository,
  outboxProcessor: OutboxProcessor,
  runtime: MarketingSignupRuntime,
): Promise<void> {
  const maintenanceDeps = makeMaintenanceDeps(outboxRepository, runtime)
  maintenanceWorker = startMaintenanceWorker(maintenanceDeps)
  outboxRecoveryWorker = startOutboxRecoveryWorker(outboxRepository, outboxProcessor)

  registerQueue(QUEUE.NAMES.MAINTENANCE, getMaintenanceQueue())
  registerQueue(QUEUE.NAMES.OUTBOX_RECOVERY, getOutboxRecoveryQueue())

  // Before the first schedule is written: a Redis lost in the middle of this start must not
  // leave the process running without its schedules.
  restoreOnReconnect(getRedisForQueue(), async () => {
    await applyMarketingQueueLimits()
    await startMaintenanceScheduler()
    await startOutboxRecoveryScheduler()
  })
  await startMaintenanceScheduler()
  await startOutboxRecoveryScheduler()
  await catchUpMissedCleanups(maintenanceDeps)
}

/**
 * Constant Contact: the only process that talks to the provider. Started even when
 * the integration is off, so its jobs are drained; the signups wait in Postgres.
 */
async function startMarketingSignup(): Promise<MarketingSignupRuntime> {
  const runtime = makeMarketingSignupRuntime()
  marketing = runtime
  reportConstantContactConfig(runtime.resolution, logger)

  // Before the first job: the limits shared by all workers live in Redis.
  await applyMarketingQueueLimits()
  marketingSignupWorker = startMarketingSignupWorker({
    useCase: runtime.useCase,
    hold: holdMarketingQueue,
    refill: () => runtime.queue.ringDue(),
  })
  registerQueue(QUEUE.NAMES.MARKETING_SIGNUP, getMarketingSignupQueue())
  publishMarketingQueueState(() => runtime.readState())
  return runtime
}

async function bootstrap() {
  try {
    logger.info('Inicializando serviços de background...')

    const outboxRepository = makeOutboxRepository()

    worker = startMailWorker(outboxRepository)
    logger.info('Mail worker iniciado')
    registerQueue(QUEUE.NAMES.MAIL, getMailQueue())

    const outboxProcessor = new OutboxProcessor(outboxRepository, makeOutboxDispatchStrategyRegistry())

    outboxDispatchWorker = startOutboxDispatchWorker(outboxProcessor)
    logger.info('Outbox dispatch worker iniciado')
    registerQueue(QUEUE.NAMES.OUTBOX_DISPATCH, getOutboxDispatchQueue())

    await startMaintenance(outboxRepository, outboxProcessor, await startMarketingSignup())

    // Metrics server is auxiliary: a bind failure must not take down the worker.
    try {
      await startMetricsServer({ port: env.METRICS_WORKER_PORT })
    } catch (metricsErr) {
      logger.error(
        { err: metricsErr },
        'Falha ao iniciar o servidor de métricas do worker; o worker continuará sem métricas',
      )
      captureError(metricsErr)
    }
  } catch (error) {
    await crashShutdown(error)
  }
}

/**
 * All workers stop taking jobs at the same moment, so an e-mail being sent has the whole
 * grace period to finish; the queues, which they still write to, close only after them.
 */
async function cleanup() {
  // First of all: a signup being tried is put back while the rest shuts down.
  marketing?.stop()

  await allSettled('Workers finalizados', [
    () => worker?.close(),
    () => outboxDispatchWorker?.close(),
    () => outboxRecoveryWorker?.close(),
    () => marketingSignupWorker?.close(),
    () => maintenanceWorker?.close(),
  ])
  for (const name of Object.values(QUEUE.NAMES)) unregisterQueue(name)
  await allSettled('Filas finalizadas', [
    () => getMailQueue().close(),
    closeOutboxDispatchQueue,
    closeOutboxRecoveryQueue,
    closeMarketingSignupQueue,
    () => getMaintenanceQueue().close(),
  ])
  await allSettled('Servidor de métricas finalizado', [stopMetricsServer])
  await allSettled('Conexões Redis finalizadas', [closeAllRedisConnections])
}

async function allSettled(done: string, tasks: (() => Promise<void> | undefined)[]): Promise<void> {
  const results = await Promise.allSettled(tasks.map(async (task) => task()))
  for (const result of results) {
    if (result.status === 'rejected')
      logger.error({ err: result.reason as unknown }, 'Erro durante o encerramento do worker')
  }
  logger.info(done)
}

closeWithGrace(
  {
    delay: 15_000,
    onTimeout: () => {
      logger.fatal('O tempo limite de limpeza para encerramento expirou após 15s. Forçando a saída.')
    },
  },
  async ({ signal, err }) => {
    if (err) {
      try {
        await cleanup()
        logger.info('Limpeza de encerramento por travamento concluída com sucesso.')
      } catch (cleanupError) {
        logger.error({ err: cleanupError }, 'Ocorreu um erro durante a limpeza de encerramento por travamento')
      }
      await crashShutdown(err)
    } else {
      logger.info({ signal }, `Recebido sinal ${signal ?? 'desconhecido'}. Iniciando graceful shutdown do worker...`)
      await cleanup()
      logger.info('Worker encerrado graciosamente.')
    }
  },
)

// Start
void bootstrap()
