import { env } from '@config/env/index'
import { prisma } from '@infra/database/prisma'
import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { createHttpClient } from '@infra/http/axios'
import { getRedisCache } from '@infra/redis/clients/clients'
import { DistributedLock } from '@infra/distributed-lock/distributed-lock'
import { EnumProviderConfig, RedisRateLimiter } from '@infra/rate-limiter/redis-rate-limiter'
import type { MarketingQueueState } from '@infra/metrics/marketing-metrics'
import {
  ConstantContactConfig,
  ConstantContactConfigResolution,
  resolveConstantContactConfig,
} from '@infra/providers/constant-contact/constant-contact-config'
import { CTCT_HTTP_DEFAULTS } from '@infra/providers/constant-contact/constant-contact-http'
import { ConstantContactAdmission } from '@infra/providers/constant-contact/constant-contact-admission'
import { ConstantContactApiClient, CTCT_API_BASE } from '@infra/providers/constant-contact/constant-contact-api-client'
import {
  ConstantContactOAuthClient,
  CTCT_TOKEN_URL,
} from '@infra/providers/constant-contact/constant-contact-oauth-client'
import { ConstantContactTokenManager } from '@infra/providers/constant-contact/constant-contact-token-manager'
import { ConstantContactListPreflight } from '@infra/providers/constant-contact/constant-contact-list-preflight'
import { EncryptedTokenStore } from '@infra/providers/constant-contact/encrypted-token-store'
import { MarketingConsentRepository } from '@modules/marketing/repositories/marketing-consent-repository.interface'
import { PrismaMarketingConsentRepository } from '@modules/marketing/repositories/prisma-marketing-consent.repository'
import { PrismaConstantContactCredentialRepository } from '@modules/marketing/repositories/prisma-constant-contact-credential.repository'
import { PrismaMarketingQueueControlRepository } from '@modules/marketing/repositories/prisma-marketing-queue-control.repository'
import { SyncMarketingSignupUseCase, SyncOutcome } from '@modules/marketing/services/sync-marketing-signup.service'
import { readMarketingQueueState } from '@modules/marketing/services/read-marketing-queue-state'
import {
  eraseFinishedSignups,
  KeepMarketingQueueMoving,
} from '@modules/marketing/services/keep-marketing-queue-moving.service'
import {
  applyMarketingQueueLimits,
  countWaitingMarketingJobs,
  ringMarketingWorker,
} from '@modules/marketing/jobs/marketing-signup-queue'

/** Explicit, bounded timeouts; no retries inside axios (it has none) and no redirects followed. */
const TOKEN_TIMEOUT_MS = 10_000
const API_TIMEOUT_MS = 8_000
const REFRESH_LOCK_KEY = 'lock:ctct-token-refresh'
const REFRESH_LOCK_TTL_MS = 30_000

export interface MarketingSignupRuntime {
  resolution: ConstantContactConfigResolution
  useCase: { execute(publicId: string): Promise<SyncOutcome> }
  queue: Pick<KeepMarketingQueueMoving, 'sweep' | 'ringDue'>
  /** The daily cleanup, whether or not sync is on. */
  eraseFinished(): Promise<void>
  /** For Prometheus; `null` when the database does not answer. */
  readState(): Promise<MarketingQueueState | null>
  /** Shutdown: a try in progress stops before its next request and is put back. */
  stop(): void
}

/**
 * One runtime per worker process. Only the worker builds this — the API process
 * never talks to Constant Contact.
 */
export function makeMarketingSignupRuntime(
  resolution: ConstantContactConfigResolution = resolveConstantContactConfig(env),
): MarketingSignupRuntime {
  const consents = new PrismaMarketingConsentRepository(new DatabaseContext())
  const base = { resolution, eraseFinished: () => eraseFinishedSignups(consents) }
  return resolution.state === 'enabled'
    ? { ...base, ...enabled(resolution.config, consents) }
    : { ...base, ...disabled(resolution.state === 'misconfigured' ? 'misconfigured' : null) }
}

const SHARED_QUEUE = {
  applyLimits: applyMarketingQueueLimits,
  countWaiting: countWaitingMarketingJobs,
  ring: ringMarketingWorker,
}

type Behaviour = Omit<MarketingSignupRuntime, 'resolution' | 'eraseFinished'>

function enabled(config: ConstantContactConfig, consents: MarketingConsentRepository): Behaviour {
  const provider = makeConstantContactProvider(config)
  const control = new PrismaMarketingQueueControlRepository(prisma)
  let stopping = false

  return {
    useCase: new SyncMarketingSignupUseCase({
      listId: config.listId,
      consents,
      control,
      ...provider,
      ring: ringMarketingWorker,
      stopping: () => stopping,
      now: Date.now,
      random: Math.random,
    }),
    queue: new KeepMarketingQueueMoving({
      consents,
      control,
      tokens: provider.tokens,
      queue: SHARED_QUEUE,
    }),
    readState: () => readMarketingQueueState({ consents, control, credentials: makeCredentialRepository() }),
    stop: () => {
      stopping = true
    },
  }
}

/**
 * Sync off: jobs are drained, signups stay as they are, and turning it on delivers them.
 * `blockedReason` is set when it is off by mistake: someone has to fix the settings.
 */
function disabled(blockedReason: string | null): Behaviour {
  return {
    useCase: { execute: () => Promise.resolve({ kind: 'disabled' }) },
    queue: { sweep: () => Promise.resolve(), ringDue: () => Promise.resolve() },
    readState: () => Promise.resolve({ overdueSeconds: 0, pausedByHandSeconds: 0, blockedReason, tokenAgeSeconds: 0 }),
    stop: () => undefined,
  }
}

function makeCredentialRepository() {
  return new PrismaConstantContactCredentialRepository(prisma)
}

/** The real provider stack — also what the live read-only check authenticates through. */
export function makeConstantContactProvider(config: ConstantContactConfig) {
  const redis = getRedisCache()
  const admission = new ConstantContactAdmission(redis, () =>
    RedisRateLimiter.getInstance(redis).tryConsume(EnumProviderConfig.CONSTANT_CONTACT_API),
  )
  const api = new ConstantContactApiClient(
    createHttpClient({ timeout: API_TIMEOUT_MS, ...CTCT_HTTP_DEFAULTS }),
    admission,
    Date.now,
    env.CTCT_API_BASE_URL ?? CTCT_API_BASE,
  )
  const oauth = new ConstantContactOAuthClient(
    createHttpClient({ timeout: TOKEN_TIMEOUT_MS, ...CTCT_HTTP_DEFAULTS }),
    config,
    Date.now,
    env.CTCT_AUTH_TOKEN_URL ?? CTCT_TOKEN_URL,
  )

  const tokens = new ConstantContactTokenManager({
    oauth,
    store: new EncryptedTokenStore(makeCredentialRepository(), config.encryptionKey),
    lock: {
      acquire: () => DistributedLock.acquire(REFRESH_LOCK_KEY, REFRESH_LOCK_TTL_MS),
      release: (token) => DistributedLock.release(REFRESH_LOCK_KEY, token),
    },
    seed: config.refreshTokenSeed,
  })

  return { tokens, api, preflight: new ConstantContactListPreflight(api, config.listId) }
}
