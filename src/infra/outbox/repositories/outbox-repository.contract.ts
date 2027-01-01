import { beforeEach, describe, expect, it } from 'vitest'
import { isOk, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'
import { IOutboxEvent, IOutboxEventStatus, IOutboxRepository } from './outbox-repository.interface'

type StoredFields = Partial<
  Pick<
    IOutboxEvent,
    | 'status'
    | 'attempts'
    | 'dispatchVersion'
    | 'occurredAt'
    | 'sendingAt'
    | 'nextAttemptAt'
    | 'failedAt'
    | 'expiresAt'
    | 'lastErrorCode'
  >
>

/** Run against the in-memory double AND Postgres: a double kinder than Postgres hides lost e-mails. */
export interface OutboxRepositoryUnderTest {
  create: () => Promise<IOutboxRepository> | IOutboxRepository
  /** Writes these fields straight into the stored event. */
  arrange: (publicId: string, fields: StoredFields) => Promise<void> | void
}

const { PENDING, SENDING, FAILED } = IOutboxEventStatus
const NOW = new Date('2026-12-31T12:00:00.000Z')
const UNKNOWN = '00000000-0000-7000-8000-000000000000'
const MINUTE = 60_000
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE)

function unwrap<T>(result: Result<T, AppError>): T {
  if (!isOk(result)) throw result.error
  return result.value
}

export function describeOutboxRepositoryContract(label: string, setup: OutboxRepositoryUnderTest): void {
  describe(`OutboxRepository contract — ${label}`, () => {
    let repository: IOutboxRepository

    beforeEach(async () => {
      repository = await setup.create()
    })

    /** Stored 10 minutes ago, unless said otherwise. */
    async function stored(fields: StoredFields = {}): Promise<string> {
      const event = unwrap(
        await repository.create({
          status: PENDING,
          type: OUTBOX_EVENT_TYPES.FORM_VISITOR_EMAIL_REQUESTED,
          payload: { name: 'Maria', email: 'maria@example.com', decisaoPorCristo: false },
        }),
      )
      await setup.arrange(event.publicId, { occurredAt: at(-10), ...fields })
      return event.publicId
    }

    const read = async (publicId: string) => unwrap(await repository.findByPublicId(publicId))
    const ids = (events: IOutboxEvent[]) => events.map((event) => event.publicId)

    describe('create', () => {
      it('starts pending, never tried, at version 0', async () => {
        const publicId = await stored()

        expect(await read(publicId)).toMatchObject({
          type: 'FormVisitorEmailRequested',
          status: PENDING,
          payload: { name: 'Maria', email: 'maria@example.com', decisaoPorCristo: false },
          attempts: 0,
          dispatchVersion: 0,
          sendingAt: undefined,
          nextAttemptAt: undefined,
          failedAt: undefined,
          expiresAt: undefined,
          lastErrorCode: undefined,
        })
      })

      it('keeps the expiry of an event that has one', async () => {
        const event = unwrap(
          await repository.create({
            status: PENDING,
            type: OUTBOX_EVENT_TYPES.PASSWORD_RESET_REQUESTED,
            payload: { userPublicId: 'u', name: 'M', email: 'm@example.com', token: 't', tokenExpiresAt: 'x' },
            expiresAt: at(30),
          }),
        )

        expect((await read(event.publicId))?.expiresAt).toEqual(at(30))
      })
    })

    it('finds nothing for an unknown id', async () => {
      expect(await read(UNKNOWN)).toBeNull()
    })

    describe('findPendingDue', () => {
      const due = (query = {}) => repository.findPendingDue({ now: NOW, limit: 10, ...query }).then(unwrap)

      it('finds what may go now, oldest first, and leaves out the rest', async () => {
        const first = await stored()
        const dueExactlyNow = await stored({ nextAttemptAt: NOW })
        await stored({ nextAttemptAt: at(1) })
        await stored({ expiresAt: NOW })
        await stored({ status: SENDING, sendingAt: at(-1) })
        await stored({ status: FAILED, failedAt: at(-1) })

        expect(ids(await due())).toEqual([first, dueExactlyNow])
      })

      it('goes on from a cursor, up to the limit', async () => {
        const [a, b, c] = [await stored(), await stored(), await stored()]
        const afterId = (await read(a))?.id

        expect(ids(await due({ afterId, limit: 1 }))).toEqual([b])
        expect(ids(await due({ afterId }))).toEqual([b, c])
      })

      it('can ask only for what expires, or only for what is old enough', async () => {
        const reset = await stored({ expiresAt: at(20) })
        const recent = await stored({ occurredAt: at(-1) })

        expect(ids(await due({ onlyExpiring: true }))).toEqual([reset])
        expect(ids(await due({ occurredBefore: at(-1) }))).toEqual([reset, recent])
        expect(ids(await due({ occurredBefore: at(-2) }))).toEqual([reset])
      })
    })

    describe('findStuck', () => {
      const stuck = (query = {}) => repository.findStuck({ stuckBefore: at(-5), limit: 10, ...query }).then(unwrap)

      it('finds what has been sending since the limit or before, oldest first', async () => {
        const old = await stored({ status: SENDING, sendingAt: at(-9) })
        const exactly = await stored({ status: SENDING, sendingAt: at(-5) })
        await stored({ status: SENDING, sendingAt: at(-4) })
        await stored()

        expect(ids(await stuck())).toEqual([old, exactly])
        expect(ids(await stuck({ limit: 1 }))).toEqual([old])
        expect(ids(await stuck({ afterId: (await read(old))?.id }))).toEqual([exactly])
      })

      it('can ask only for what expires', async () => {
        await stored({ status: SENDING, sendingAt: at(-9) })
        const reset = await stored({ status: SENDING, sendingAt: at(-9), expiresAt: at(20) })

        expect(ids(await stuck({ onlyExpiring: true }))).toEqual([reset])
      })
    })

    describe('claim', () => {
      const claim = (publicId: string, filter = {}) =>
        repository
          .claim({ publicId, fromStatus: PENDING, expectedVersion: 0, maxAttempts: 5, now: NOW, ...filter })
          .then(unwrap)

      it('is won once: it counts the attempt and gives the event a new version', async () => {
        const publicId = await stored({ nextAttemptAt: at(-1), attempts: 2 })

        expect(await claim(publicId)).toBe(true)
        expect(await claim(publicId)).toBe(false)
        expect(await read(publicId)).toMatchObject({
          status: SENDING,
          sendingAt: NOW,
          nextAttemptAt: undefined,
          attempts: 3,
          dispatchVersion: 1,
        })
      })

      it.each<[string, StoredFields]>([
        ['another version', { dispatchVersion: 1 }],
        ['no attempt left', { attempts: 5 }],
        ['a wait not over', { nextAttemptAt: at(1) }],
        ['an expired event', { expiresAt: NOW }],
        ['an event that failed for good', { status: FAILED }],
      ])('is refused for %s', async (_case, fields) => {
        expect(await claim(await stored(fields))).toBe(false)
      })

      it('takes over an event stuck in sending, but not one still within the limit', async () => {
        const stuck = await stored({ status: SENDING, sendingAt: at(-5) })
        const working = await stored({ status: SENDING, sendingAt: at(-4) })
        const filter = { fromStatus: SENDING, stuckBefore: at(-5) }

        expect(await claim(stuck, filter)).toBe(true)
        expect(await claim(working, filter)).toBe(false)
      })
    })

    describe('what the holder of a claim may write', () => {
      const claimed = () => stored({ status: SENDING, sendingAt: at(-1), attempts: 1, dispatchVersion: 3 })

      it('puts the event back to wait, with the reason', async () => {
        const publicId = await claimed()

        const reverted = await repository.revertSendingToPending({
          publicId,
          expectedVersion: 3,
          nextAttemptAt: at(5),
          lastErrorCode: 'TRANSIENT_RETRY',
        })

        expect(unwrap(reverted)).toBe(true)
        expect(await read(publicId)).toMatchObject({
          status: PENDING,
          sendingAt: undefined,
          nextAttemptAt: at(5),
          lastErrorCode: 'TRANSIENT_RETRY',
          attempts: 1,
        })
      })

      it('gives the attempt back when the wait was not its fault', async () => {
        const publicId = await claimed()

        unwrap(
          await repository.revertSendingToPending({
            publicId,
            expectedVersion: 3,
            nextAttemptAt: at(5),
            lastErrorCode: 'BREVO_QUOTA_EXCEEDED',
            refundAttempt: true,
          }),
        )

        expect((await read(publicId))?.attempts).toBe(0)
      })

      it('marks it as failed for good', async () => {
        const publicId = await claimed()

        const failed = await repository.markTerminalFailed({
          publicId,
          fromStatus: SENDING,
          expectedVersion: 3,
          lastErrorCode: 'PROVIDER_PERMANENT',
          failedAt: NOW,
        })

        expect(unwrap(failed)).toBe(true)
        expect(await read(publicId)).toMatchObject({
          status: FAILED,
          sendingAt: undefined,
          nextAttemptAt: undefined,
          failedAt: NOW,
          lastErrorCode: 'PROVIDER_PERMANENT',
        })
      })

      it('erases it', async () => {
        const publicId = await claimed()

        expect(unwrap(await repository.deleteByVersion(publicId, 3))).toBe(true)
        expect(await read(publicId)).toBeNull()
      })

      it('changes nothing once someone else holds the event', async () => {
        const publicId = await claimed()
        const before = await read(publicId)
        const late = { publicId, expectedVersion: 2, lastErrorCode: 'LATE' }

        expect(unwrap(await repository.revertSendingToPending({ ...late, nextAttemptAt: null }))).toBe(false)
        expect(unwrap(await repository.markTerminalFailed({ ...late, fromStatus: SENDING, failedAt: NOW }))).toBe(false)
        expect(unwrap(await repository.deleteByVersion(publicId, 2))).toBe(false)
        expect(await read(publicId)).toEqual(before)
      })
    })

    describe('events that failed for good', () => {
      it('are listed newest first, up to the limit', async () => {
        const older = await stored({ status: FAILED, occurredAt: at(-20) })
        const newer = await stored({ status: FAILED, occurredAt: at(-10) })
        await stored()

        expect(ids(unwrap(await repository.findFailed(10)))).toEqual([newer, older])
        expect(ids(unwrap(await repository.findFailed(1)))).toEqual([newer])
      })

      it('start over when retried: every attempt back, no trace of the failure', async () => {
        const publicId = await stored({
          status: FAILED,
          failedAt: at(-1),
          attempts: 5,
          dispatchVersion: 5,
          lastErrorCode: 'PROVIDER_PERMANENT',
        })

        expect(unwrap(await repository.retryFailed(publicId))).toBe(true)
        expect(await read(publicId)).toMatchObject({
          status: PENDING,
          attempts: 0,
          dispatchVersion: 6,
          failedAt: undefined,
          nextAttemptAt: undefined,
          lastErrorCode: undefined,
        })
      })

      it('are the only ones that can be retried', async () => {
        const publicId = await stored()

        expect(unwrap(await repository.retryFailed(publicId))).toBe(false)
        expect(unwrap(await repository.retryFailed(UNKNOWN))).toBe(false)
      })
    })

    describe('erasing', () => {
      it('erases one event and no other, and does not mind when it is already gone', async () => {
        const publicId = await stored()
        const other = await stored()

        unwrap(await repository.delete(publicId))
        unwrap(await repository.delete(publicId))

        expect(await read(publicId)).toBeNull()
        expect(await read(other)).not.toBeNull()
      })

      it('erases expired events in batches, and says when more remain', async () => {
        const [a, b] = [await stored({ expiresAt: at(-2) }), await stored({ expiresAt: NOW })]
        const valid = await stored({ expiresAt: at(1) })
        const forever = await stored()

        expect(unwrap(await repository.deleteExpired(NOW, 1))).toEqual({ deleted: 1, hasMore: true })
        expect([await read(a), (await read(b))?.publicId]).toEqual([null, b])
        expect(unwrap(await repository.deleteExpired(NOW, 2))).toEqual({ deleted: 1, hasMore: false })
        expect(unwrap(await repository.deleteExpired(NOW, 2))).toEqual({ deleted: 0, hasMore: false })
        expect([await read(valid), await read(forever)]).not.toContain(null)
      })

      it('erases old failures in batches, by the day they failed', async () => {
        await stored({ status: FAILED, failedAt: at(-5) })
        await stored({ status: FAILED, failedAt: at(-6) })
        const recent = await stored({ status: FAILED, failedAt: at(-4), occurredAt: at(-99) })
        const waiting = await stored({ occurredAt: at(-99) })

        expect(unwrap(await repository.deleteFailedOlderThan(at(-5), 1))).toEqual({ deleted: 1, hasMore: true })
        expect(unwrap(await repository.deleteFailedOlderThan(at(-5), 5))).toEqual({ deleted: 1, hasMore: false })
        expect([await read(recent), await read(waiting)]).not.toContain(null)
      })

      it('goes by the day of the event when nobody wrote down when it failed', async () => {
        const undated = await stored({ status: FAILED, occurredAt: at(-9) })

        unwrap(await repository.deleteFailedOlderThan(at(-5), 5))

        expect(await read(undated)).toBeNull()
      })
    })

    it('counts what is still waiting or sending after a given age', async () => {
      await stored({ occurredAt: at(-9) })
      await stored({ occurredAt: at(-9), status: SENDING, sendingAt: at(-1) })
      await stored({ occurredAt: at(-9), status: FAILED })
      await stored({ occurredAt: at(-5) })

      expect(unwrap(await repository.countValidOlderThan(at(-5)))).toEqual({ pending: 1, sending: 1 })
    })

    describe('backlog', () => {
      const backlog = () => repository.getBacklogMetrics(NOW, 5 * MINUTE).then(unwrap)

      it('is empty without events', async () => {
        expect(await backlog()).toEqual({ oldestPendingOccurredAt: null, oldestDueAt: null, stuckSendingCount: 0 })
      })

      it('measures the oldest due event even when others were already tried', async () => {
        await stored({ occurredAt: at(-120) })
        await stored({ occurredAt: at(-300), nextAttemptAt: at(-1) })

        expect(await backlog()).toMatchObject({ oldestPendingOccurredAt: at(-300), oldestDueAt: at(-120) })
      })

      it('counts a tried event as due only since its next attempt', async () => {
        await stored({ occurredAt: at(-300), nextAttemptAt: at(-2) })
        await stored({ occurredAt: at(-400), nextAttemptAt: at(2) })
        await stored({ occurredAt: at(-500), expiresAt: NOW })

        expect(await backlog()).toMatchObject({ oldestPendingOccurredAt: at(-400), oldestDueAt: at(-2) })
      })

      it('counts the events stuck in sending', async () => {
        await stored({ status: SENDING, sendingAt: at(-5) })
        await stored({ status: SENDING, sendingAt: at(-4) })

        expect((await backlog()).stuckSendingCount).toBe(1)
      })
    })
  })
}
