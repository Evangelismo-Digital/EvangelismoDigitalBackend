import type Redis from 'ioredis'
import { logger } from '@infra/logger'

/**
 * Redis here saves nothing to disk, so a restart erases what the worker wrote when it
 * started: the schedules and the queue limits. Writes them again on every reconnection.
 * Call it once the connection is up; `restore` must be safe to repeat.
 */
export function restoreOnReconnect(redis: Pick<Redis, 'on'>, restore: () => Promise<void>): void {
  redis.on('ready', () => {
    restore().catch((err: unknown) => {
      logger.error({ err }, 'Falha ao restaurar agendamentos e limites após a reconexão com o Redis')
    })
  })
}
