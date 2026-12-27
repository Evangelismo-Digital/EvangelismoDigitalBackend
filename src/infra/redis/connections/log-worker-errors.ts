import type { Worker } from 'bullmq'
import { logger } from '@infra/logger'
import { captureError } from '@infra/sentry/capture'
import { isRedisConnectivityError } from './redis-outage-logger'

/**
 * Without a listener, BullMQ prints a worker's own errors with `console.error`,
 * where neither the logs nor Sentry see them. A Redis outage is left out: the
 * connection already reports it once (`attachRedisLogger`), and the worker would
 * repeat it on every attempt to reconnect.
 */
export function logWorkerErrors(worker: Pick<Worker, 'on'>, name: string): void {
  worker.on('error', (err) => {
    if (isRedisConnectivityError(err)) return

    logger.error({ err, worker: name }, 'Erro interno do worker')
    captureError(err, { worker: name })
  })
}
