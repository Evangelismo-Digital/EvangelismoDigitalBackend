import { describe, it, expect, beforeEach } from 'vitest'
import { isOk, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import {
  CreateMarketingConsentInput,
  LeasedSignup,
  LEASE_MS,
  MarketingConsentRepository,
} from './marketing-consent-repository.interface'

/** Run against the in-memory double AND Postgres: a double that lends a signup twice would hide duplicates. */
export interface MarketingConsentRepositoryUnderTest {
  create: () => Promise<MarketingConsentRepository> | MarketingConsentRepository
  /** A stored form the signup may point at; returns its internal id. */
  createSubmission: (email: string) => Promise<number> | number
  /** Makes everything stored so far look this much older. */
  passTime: (ms: number) => Promise<void> | void
}

const LIST = '0b5f8a52-1d0e-4c55-9a3e-2f6b7d1c9e40'
const OTHER_LIST = '7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f'
const UNKNOWN = '00000000-0000-7000-8000-000000000000'
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const CRASH_WAITS = [0, 2 * MINUTE, 8 * MINUTE]
const KEEP = { SUCCEEDED: DAY, SUPERSEDED: DAY, DEAD: 30 * DAY }

function unwrap<T>(result: Result<T, AppError>): T {
  if (!isOk(result)) throw result.error
  return result.value
}

export function describeMarketingConsentRepositoryContract(
  label: string,
  setup: MarketingConsentRepositoryUnderTest,
): void {
  describe(`MarketingConsentRepository contract — ${label}`, () => {
    let repository: MarketingConsentRepository
    let formSubmissionId: number

    beforeEach(async () => {
      repository = await setup.create()
      formSubmissionId = await setup.createSubmission('maria@example.com')
    })

    async function signup(overrides: Partial<CreateMarketingConsentInput> = {}) {
      return unwrap(
        await repository.create({
          formSubmissionId,
          email: 'maria@example.com',
          firstName: 'Maria',
          lastName: 'Souza',
          listId: LIST,
          source: 'forms.submit-form',
          consentTextVersion: 'v1',
          ...overrides,
        }),
      )
    }

    async function borrow(publicId: string): Promise<LeasedSignup> {
      const result = unwrap(await repository.claim(publicId, CRASH_WAITS))
      if (!result.claimed) throw new Error(`not claimed: ${result.reason}`)
      return result.signup
    }

    const refusal = async (publicId: string) => {
      const result = unwrap(await repository.claim(publicId, CRASH_WAITS))
      return result.claimed ? 'claimed' : result.reason
    }

    const finished = async (publicId: string, status: 'SUCCEEDED' | 'DEAD' | 'SUPERSEDED') => {
      const held = await borrow(publicId)
      expect(unwrap(await repository.finish(held, { status, reason: 'created', httpStatus: 201 }))).toBe(true)
    }

    const summary = async (publicId: string) =>
      unwrap(await repository.list({ limit: 50 })).find((row) => row.publicId === publicId)

    describe('saving', () => {
      it('is waiting, due at once and never tried', async () => {
        const { publicId } = await signup()

        expect(publicId).toMatch(/^[0-9a-f-]{36}$/)
        expect(await summary(publicId)).toMatchObject({ status: 'PENDING', tries: 0, lastReason: null })
        expect(unwrap(await repository.findDue(10)).map((due) => due.publicId)).toEqual([publicId])
      })

      it('replaces an older signup of the same person that is still waiting', async () => {
        const older = await signup()
        const newer = await signup()

        expect(await summary(older.publicId)).toMatchObject({ status: 'SUPERSEDED', lastReason: 'newer_opt_in' })
        expect(await summary(newer.publicId)).toMatchObject({ status: 'PENDING' })
      })

      it('leaves alone other people, other lists, and a signup being delivered right now', async () => {
        const otherPerson = await signup({
          email: 'joana@example.com',
          formSubmissionId: await setup.createSubmission('joana@example.com'),
        })
        const otherList = await signup({ listId: OTHER_LIST })
        const inProgress = await signup()
        await borrow(inProgress.publicId)

        await signup()

        expect((await summary(otherPerson.publicId))?.status).toBe('PENDING')
        expect((await summary(otherList.publicId))?.status).toBe('PENDING')
        expect((await summary(inProgress.publicId))?.status).toBe('PROCESSING')
      })
    })

    describe('borrowing', () => {
      it('hands over the person, counts the try and lends for two minutes', async () => {
        const { publicId } = await signup()

        const held = await borrow(publicId)

        expect(held).toMatchObject({
          publicId,
          tries: 1,
          email: 'maria@example.com',
          firstName: 'Maria',
          lastName: 'Souza',
          listId: LIST,
        })
        expect(LEASE_MS).toBe(120_000)
        expect(await summary(publicId)).toMatchObject({ status: 'PROCESSING', tries: 1 })
        expect(await refusal(publicId)).toBe('not_due')
      })

      it('carries missing names as null', async () => {
        const { publicId } = await signup({ firstName: undefined, lastName: undefined })

        expect(await borrow(publicId)).toMatchObject({ firstName: null, lastName: null })
      })

      it('lets exactly one of two workers have it', async () => {
        const { publicId } = await signup()

        const results = await Promise.all([
          repository.claim(publicId, CRASH_WAITS),
          repository.claim(publicId, CRASH_WAITS),
        ])

        expect(results.map(unwrap).filter((result) => result.claimed)).toHaveLength(1)
      })

      it('is available again when the loan ends, so a crashed worker loses nothing', async () => {
        const { publicId } = await signup()
        const crashed = await borrow(publicId)

        await setup.passTime(LEASE_MS - 5_000)
        expect(await refusal(publicId)).toBe('not_due')
        await setup.passTime(6_000)

        const taken = await borrow(publicId)
        expect(taken.tries).toBe(2)
        expect(
          unwrap(await repository.finish(crashed, { status: 'SUCCEEDED', reason: 'created', httpStatus: 201 })),
        ).toBe(false)
        expect(
          unwrap(await repository.release(crashed, { delayMs: 0, reason: 'x', httpStatus: null, countsAsTry: true })),
        ).toBeNull()
        expect((await summary(publicId))?.status).toBe('PROCESSING')
      })

      it('makes a signup that keeps crashing its worker wait longer each time', async () => {
        const { publicId } = await signup()
        await borrow(publicId)
        await setup.passTime(LEASE_MS + 1_000)
        await borrow(publicId) // second crash: 2 more minutes on top of the loan

        await setup.passTime(LEASE_MS + 1_000)
        expect(await refusal(publicId)).toBe('not_due')
        await setup.passTime(2 * MINUTE)

        expect((await borrow(publicId)).tries).toBe(3)
      })

      it('keeps using the last crash wait beyond the end of the list', async () => {
        const { publicId } = await signup()
        for (const wait of [0, 2, 8, 8]) {
          await borrow(publicId)
          await setup.passTime(LEASE_MS + wait * MINUTE + 1_000)
        }

        expect((await borrow(publicId)).tries).toBe(5)
      })

      it('says when a waiting signup is due', async () => {
        const { publicId } = await signup()
        const due = unwrap(
          await repository.release(await borrow(publicId), {
            delayMs: 30_000,
            reason: 'timeout',
            httpStatus: null,
            countsAsTry: true,
          }),
        )

        expect(unwrap(await repository.claim(publicId, CRASH_WAITS))).toEqual({
          claimed: false,
          reason: 'not_due',
          nextAttemptAt: due?.nextAttemptAt,
        })
      })

      it.each(['SUCCEEDED', 'DEAD', 'SUPERSEDED'] as const)(
        'never lends a %s signup, nor one that does not exist',
        async (status) => {
          const { publicId } = await signup()
          await finished(publicId, status)
          await setup.passTime(40 * DAY)

          expect(await refusal(publicId)).toBe('nothing_to_do')
          expect(await refusal(UNKNOWN)).toBe('nothing_to_do')
        },
      )
    })

    describe('recording the result', () => {
      it('finishes with the reason and HTTP status, once', async () => {
        const { publicId } = await signup()
        const held = await borrow(publicId)
        const outcome = { status: 'SUCCEEDED' as const, reason: 'created', httpStatus: 201 }

        expect(unwrap(await repository.finish(held, outcome))).toBe(true)
        expect(unwrap(await repository.finish(held, outcome))).toBe(false)
        expect(await summary(publicId)).toMatchObject({
          status: 'SUCCEEDED',
          lastReason: 'created',
          lastHttpStatus: 201,
        })
      })

      it.each([
        [true, 1],
        [false, 0],
      ])('puts it back to wait; counting the try: %s', async (countsAsTry, tries) => {
        const { publicId } = await signup()

        await repository.release(await borrow(publicId), {
          delayMs: 30_000,
          reason: 'provider_unavailable',
          httpStatus: 503,
          countsAsTry,
        })

        expect(await summary(publicId)).toMatchObject({
          status: 'PENDING',
          tries,
          lastReason: 'provider_unavailable',
          lastHttpStatus: 503,
        })
        expect(await refusal(publicId)).toBe('not_due')
        await setup.passTime(31_000)
        expect((await borrow(publicId)).tries).toBe(tries + 1)
      })
    })

    describe('finding work', () => {
      it('lists due and abandoned signups, longest-waiting first, up to the limit', async () => {
        const people = ['a@example.com', 'b@example.com', 'c@example.com']
        const ids: string[] = []
        for (const email of people) {
          const { publicId } = await signup({ email, formSubmissionId: await setup.createSubmission(email) })
          ids.push(publicId)
          await setup.passTime(10_000)
        }
        await borrow(ids[0]) // abandoned: its loan will end after the other two became due
        await setup.passTime(LEASE_MS + 1_000)

        expect(unwrap(await repository.findDue(10)).map((due) => due.publicId)).toEqual([ids[1], ids[2], ids[0]])
        expect(unwrap(await repository.findDue(2))).toHaveLength(2)
      })

      it('ignores signups on loan, waiting or finished', async () => {
        const { publicId } = await signup()
        await finished(publicId, 'SUCCEEDED')
        const lent = await signup()
        await borrow(lent.publicId)

        expect(unwrap(await repository.findDue(10))).toEqual([])
        expect(unwrap(await repository.oldestDueMs())).toBe(0)
      })

      it('tells how long the oldest due signup has waited', async () => {
        await signup()
        await setup.passTime(HOUR)

        const waited = unwrap(await repository.oldestDueMs())
        expect(waited).toBeGreaterThanOrEqual(HOUR)
        expect(waited).toBeLessThan(HOUR + MINUTE)
      })
    })

    describe('operating', () => {
      it('lists by status without the address', async () => {
        const { publicId } = await signup()
        await finished(publicId, 'DEAD')
        await signup()

        const dead = unwrap(await repository.list({ status: 'DEAD', limit: 10 }))

        expect(dead.map((row) => row.publicId)).toEqual([publicId])
        expect(JSON.stringify(dead)).not.toContain('maria')
      })

      it('revives a dead signup with every try available again and its original opt-in date', async () => {
        const { publicId } = await signup()
        await finished(publicId, 'DEAD')
        await setup.passTime(5 * DAY)
        const before = await summary(publicId)

        expect(unwrap(await repository.revive({ publicId }, 10)).map((row) => row.publicId)).toEqual([publicId])

        const revived = await borrow(publicId)
        expect(revived.tries).toBe(1)
        expect(revived.consentedAt).toEqual(before?.consentedAt)
      })

      it('revives only dead signups', async () => {
        const { publicId } = await signup()
        await finished(publicId, 'SUCCEEDED')
        const dead = await signup({ listId: OTHER_LIST })
        await finished(dead.publicId, 'DEAD')

        expect(unwrap(await repository.revive({ publicId }, 10))).toEqual([])
        expect(unwrap(await repository.revive('all_dead', 10)).map((row) => row.publicId)).toEqual([dead.publicId])
      })
    })

    describe('erasing', () => {
      it.each([
        ['SUCCEEDED', DAY],
        ['SUPERSEDED', DAY],
        ['DEAD', 30 * DAY],
      ] as const)('erases %s only once its time has passed', async (status, keptFor) => {
        const { publicId } = await signup()
        await finished(publicId, status)

        await setup.passTime(keptFor - MINUTE)
        expect(unwrap(await repository.eraseFinished(KEEP, 10))).toBe(0)
        await setup.passTime(2 * MINUTE)
        expect(unwrap(await repository.eraseFinished(KEEP, 10))).toBe(1)
        expect(await summary(publicId)).toBeUndefined()
      })

      it('never erases a signup still waiting or being delivered, however old', async () => {
        const waiting = await signup({ listId: OTHER_LIST })
        const lent = await signup()
        await borrow(lent.publicId)
        await setup.passTime(400 * DAY)

        expect(unwrap(await repository.eraseFinished(KEEP, 10))).toBe(0)
        expect(await summary(waiting.publicId)).toBeDefined()
        expect(await summary(lent.publicId)).toBeDefined()
      })

      it('erases at most one batch at a time', async () => {
        for (const listId of [LIST, OTHER_LIST]) await finished((await signup({ listId })).publicId, 'SUCCEEDED')
        await setup.passTime(2 * DAY)

        expect(unwrap(await repository.eraseFinished(KEEP, 1))).toBe(1)
        expect(unwrap(await repository.eraseFinished(KEEP, 1))).toBe(1)
        expect(unwrap(await repository.eraseFinished(KEEP, 1))).toBe(0)
      })
    })
  })
}
