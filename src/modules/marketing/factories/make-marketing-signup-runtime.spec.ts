import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ok } from '@common/utils/result'

const queue = vi.hoisted(() => ({
  applyMarketingQueueLimits: vi.fn(async () => {}),
  countWaitingMarketingJobs: vi.fn(async () => 0),
  ringMarketingWorker: vi.fn(async () => true),
}))
const stores = vi.hoisted(() => ({
  claim: vi.fn(),
  findDue: vi.fn(),
  release: vi.fn(),
  eraseFinished: vi.fn(),
}))
vi.mock('@infra/database/prisma', () => ({ prisma: {} }))
vi.mock('@infra/database/prisma/helpers/database-context', () => ({ DatabaseContext: class {} }))
vi.mock('@infra/redis/clients/clients', () => ({ getRedisCache: () => ({}) }))
vi.mock('@modules/marketing/jobs/marketing-signup-queue', () => queue)
vi.mock('@modules/marketing/repositories/prisma-marketing-consent.repository', () => ({
  PrismaMarketingConsentRepository: class {
    claim = stores.claim
    findDue = stores.findDue
    release = stores.release
    eraseFinished = stores.eraseFinished
    oldestDueMs = async () => ok(90_000)
  },
}))
vi.mock('@modules/marketing/repositories/prisma-marketing-queue-control.repository', () => ({
  PrismaMarketingQueueControlRepository: class {
    gate = async () => ok({ open: true })
    pausedByHandForMs = async () => ok(0)
  },
}))
vi.mock('@modules/marketing/repositories/prisma-constant-contact-credential.repository', () => ({
  PrismaConstantContactCredentialRepository: class {
    load = async () => ok(null)
  },
}))

import { makeMarketingSignupRuntime } from './make-marketing-signup-runtime'

const LIST = '0b5f8a52-1d0e-4c55-9a3e-2f6b7d1c9e40'
const due = { publicId: 'signup-1', nextAttemptAt: new Date(0) }
const enabled = () =>
  makeMarketingSignupRuntime({
    state: 'enabled',
    config: {
      clientId: 'id',
      clientSecret: 'secret',
      refreshTokenSeed: undefined,
      listId: LIST,
      encryptionKey: Buffer.alloc(32, 3),
    },
  })

describe('makeMarketingSignupRuntime', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stores.findDue.mockResolvedValue(ok([due]))
    stores.release.mockResolvedValue(ok(due))
    stores.eraseFinished.mockResolvedValue(ok(0))
    stores.claim.mockResolvedValue(
      ok({
        claimed: true,
        signup: {
          publicId: 'signup-1',
          lease: new Date(),
          tries: 1,
          email: 'maria@example.com',
          firstName: null,
          lastName: null,
          listId: LIST,
          consentedAt: new Date(),
        },
      }),
    )
  })

  describe('with sync on', () => {
    it('rings for what is due', async () => {
      await enabled().queue.ringDue()

      expect(queue.ringMarketingWorker).toHaveBeenCalledExactlyOnceWith(due)
    })

    it('reads the state of the queue from the database', async () => {
      expect(await enabled().readState()).toEqual({
        overdueSeconds: 90,
        pausedByHandSeconds: 0,
        blockedReason: null,
        tokenAgeSeconds: 0,
      })
    })

    it('after stop, puts a signup straight back instead of sending anything', async () => {
      const runtime = enabled()
      runtime.stop()

      expect(await runtime.useCase.execute('signup-1')).toEqual({ kind: 'waiting' })

      expect(stores.release).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ publicId: 'signup-1' }),
        expect.objectContaining({ reason: 'shutting_down', delayMs: 0, countsAsTry: false }),
      )
    })
  })

  describe('with sync off', () => {
    const disabled = () => makeMarketingSignupRuntime({ state: 'disabled' })

    it('lets jobs drain without touching the signups', async () => {
      const runtime = disabled()

      expect(await runtime.useCase.execute('signup-1')).toEqual({ kind: 'disabled' })
      await runtime.queue.sweep()
      await runtime.queue.ringDue()
      runtime.stop()

      expect(stores.claim).not.toHaveBeenCalled()
      expect(stores.findDue).not.toHaveBeenCalled()
      expect(queue.ringMarketingWorker).not.toHaveBeenCalled()
      expect(queue.applyMarketingQueueLimits).not.toHaveBeenCalled()
    })

    it('counts as blocked when it is off by mistake, so the alert fires', async () => {
      const runtime = makeMarketingSignupRuntime({ state: 'misconfigured', problems: ['CTCT_LIST_ID'] })

      expect(await runtime.readState()).toMatchObject({ blockedReason: 'misconfigured' })
      expect(await runtime.useCase.execute('signup-1')).toEqual({ kind: 'disabled' })
    })

    it('raises no alert: nothing is overdue, paused or blocked', async () => {
      expect(await disabled().readState()).toEqual({
        overdueSeconds: 0,
        pausedByHandSeconds: 0,
        blockedReason: null,
        tokenAgeSeconds: 0,
      })
    })
  })

  it.each([
    ['on', enabled],
    ['off', () => makeMarketingSignupRuntime({ state: 'disabled' })],
  ])('erases finished signups with sync %s', async (_state, make) => {
    await make().eraseFinished()

    expect(stores.eraseFinished).toHaveBeenCalledTimes(1)
  })
})
