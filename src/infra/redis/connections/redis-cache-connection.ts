import { env } from '@config/env/index'
import Redis from 'ioredis'
import { attachOutageLogging } from './attach-outage-logging'
import { REDIS_LOGS } from '@common/messages/constants/logs/redis'
import { REDIS_WIRE_PROTOCOL } from './redis-wire-protocol'

/**
 * The cache is optional by design: each command gives up quickly (`commandTimeout`,
 * `maxRetriesPerRequest`) and the caller serves from source. The connection itself
 * never gives up — answering `null` here would close it until the process restarts.
 */
const RECONNECT_BACKOFF_STEP_MS = 50
const RECONNECT_BACKOFF_MAX_MS = 500

export function createRedisCacheConnection() {
  const redis = new Redis({
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    password: env.REDIS_PASSWORD || undefined,
    db: env.REDIS_DB,
    protocol: REDIS_WIRE_PROTOCOL,
    commandTimeout: 1000,
    connectTimeout: 2000,
    enableOfflineQueue: true,
    maxRetriesPerRequest: 1,
    retryStrategy: (times) => Math.min(times * RECONNECT_BACKOFF_STEP_MS, RECONNECT_BACKOFF_MAX_MS),
  })

  attachOutageLogging(redis, 'cache', REDIS_LOGS.CACHE_UNEXPECTED_ERROR)

  return redis
}
