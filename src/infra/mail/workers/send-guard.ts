import { v5 as uuidv5 } from 'uuid'
import { REDIS_CONSTANTS } from '@common/messages/constants/redis/redis'
import { WORKER_CONSTANTS } from '@common/messages/constants/workers/workers'
import { logger } from '@infra/logger'
import { getRedisCache } from '@infra/redis/clients/clients'

const { COMPLETED_SECONDS, PROCESSING_SECONDS, REFUSALS_SECONDS } = WORKER_CONSTANTS.IDEMPOTENCY_TTL
const sendKey = (publicId: string) => `${REDIS_CONSTANTS.KEYS.IDEMPOTENCY_EMAIL_PREFIX}${publicId}`
const refusalsKey = (publicId: string) => `${REDIS_CONSTANTS.KEYS.EMAIL_REFUSALS_PREFIX}${publicId}`

/**
 * What Redis remembers about one e-mail, so that it goes out once.
 *
 * `begin` and `idempotencyKey` run BEFORE the send and may throw: nothing went out yet.
 * What runs after it never throws: an e-mail already sent must not be tried again only
 * because Redis could not write that down.
 */
export function sendGuardFor(publicId: string) {
  const redis = getRedisCache()

  async function afterTheSend(write: () => Promise<unknown>): Promise<void> {
    try {
      await write()
    } catch (err) {
      logger.warn({ err, publicId }, 'Redis não registrou o resultado do envio do e-mail')
    }
  }

  return {
    async begin(): Promise<'mine' | 'sent' | 'busy'> {
      if (await redis.set(sendKey(publicId), 'processing', 'EX', PROCESSING_SECONDS, 'NX')) return 'mine'
      return (await redis.get(sendKey(publicId))) === 'completed' ? 'sent' : 'busy'
    },

    /** The same while no one knows if the provider took the e-mail; a new one after each refusal. */
    async idempotencyKey(): Promise<string> {
      return uuidv5((await redis.get(refusalsKey(publicId))) ?? '0', publicId)
    },

    sent: () => afterTheSend(() => redis.set(sendKey(publicId), 'completed', 'EX', COMPLETED_SECONDS)),

    refused: () =>
      afterTheSend(() =>
        redis.multi().incr(refusalsKey(publicId)).expire(refusalsKey(publicId), REFUSALS_SECONDS).exec(),
      ),

    release: () => afterTheSend(() => redis.del(sendKey(publicId))),
  }
}

export type SendGuard = ReturnType<typeof sendGuardFor>
