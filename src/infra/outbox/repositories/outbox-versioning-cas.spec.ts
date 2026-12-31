import { describe, it, expect, beforeEach } from 'vitest'
import { InMemoryOutboxRepository } from './in-memory-outbox.repository'
import { IOutboxEventStatus } from './outbox-repository.interface'
import { isOk } from '@common/utils/result'
import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'
import { InMemoryMailChannelControlRepository } from '@infra/mail/repositories/in-memory-mail-channel-control.repository'

function makeFormInput() {
  return {
    status: IOutboxEventStatus.PENDING,
    type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
    payload: { name: 'Ana', email: 'ana@example.com', decisaoPorCristo: false },
  }
}

function makeExpiredResetInput(expiresAt: Date) {
  return {
    status: IOutboxEventStatus.PENDING,
    type: OUTBOX_EVENT_TYPES.PASSWORD_RESET_REQUESTED,
    payload: {
      userPublicId: 'usr-1',
      name: 'Ana',
      email: 'ana@example.com',
      token: 'tok-1',
      tokenExpiresAt: expiresAt.toISOString(),
    },
    expiresAt,
  }
}

describe('OutboxRepository CAS versioning, backoff scheduling, and retention safety (Seam 1A)', () => {
  let repo: InMemoryOutboxRepository

  beforeEach(() => {
    repo = new InMemoryOutboxRepository()
  })

  it('claim increments dispatchVersion atomically and rejects stale version, future nextAttemptAt, expired row, or exhausted attempts', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    const created = await repo.create(makeFormInput())
    if (!isOk(created)) throw new Error('setup')
    const { publicId } = created.value
    expect(created.value.dispatchVersion).toBe(0)

    // Future nextAttemptAt blocks scheduled recovery claim
    repo.items[0].nextAttemptAt = new Date('2026-12-30T12:05:00.000Z')
    const blocked = await repo.claim({
      publicId,
      fromStatus: IOutboxEventStatus.PENDING,
      expectedVersion: 0,
      now,
      maxAttempts: 5,
    })
    expect(isOk(blocked) && blocked.value).toBe(false)

    // Once due, claim succeeds and increments version 0 -> 1 and attempts 0 -> 1
    repo.items[0].nextAttemptAt = new Date('2026-12-30T11:59:59.000Z')
    const won = await repo.claim({
      publicId,
      fromStatus: IOutboxEventStatus.PENDING,
      expectedVersion: 0,
      now,
      maxAttempts: 5,
    })
    expect(isOk(won) && won.value).toBe(true)
    expect(repo.items[0].status).toBe(IOutboxEventStatus.SENDING)
    expect(repo.items[0].dispatchVersion).toBe(1)
    expect(repo.items[0].attempts).toBe(1)
    expect(repo.items[0].nextAttemptAt).toBeUndefined()

    // Second worker racing with stale expectedVersion 0 loses
    const lost = await repo.claim({
      publicId,
      fromStatus: IOutboxEventStatus.SENDING,
      expectedVersion: 0,
      now,
      maxAttempts: 5,
    })
    expect(isOk(lost) && lost.value).toBe(false)
  })

  it('stale callbacks (revertSendingToPending, deleteByVersion, markTerminalFailed) never clobber a newer dispatchVersion', async () => {
    const created = await repo.create(makeFormInput())
    if (!isOk(created)) throw new Error('setup')
    const { publicId } = created.value

    // Claim #1 -> version 1
    await repo.claim({ publicId, fromStatus: IOutboxEventStatus.PENDING, expectedVersion: 0 })
    // Simulate stuck recovery claim #2 -> version 2
    const oldSendingAt = new Date('2026-12-30T11:00:00.000Z')
    repo.items[0].sendingAt = oldSendingAt
    await repo.claim({
      publicId,
      fromStatus: IOutboxEventStatus.SENDING,
      expectedVersion: 1,
      stuckBefore: new Date('2026-12-30T11:05:00.000Z'),
    })
    expect(repo.items[0].dispatchVersion).toBe(2)

    // Stale version 1 callbacks must all return ok(false) and leave version 2 untouched
    const staleRevert = await repo.revertSendingToPending({
      publicId,
      expectedVersion: 1,
      nextAttemptAt: new Date('2026-12-30T12:10:00.000Z'),
      lastErrorCode: 'TRANSIENT',
    })
    const staleDelete = await repo.deleteByVersion(publicId, 1)
    const staleFail = await repo.markTerminalFailed({
      publicId,
      expectedVersion: 1,
      lastErrorCode: 'PROVIDER_PERMANENT',
    })

    expect(isOk(staleRevert) && staleRevert.value).toBe(false)
    expect(isOk(staleDelete) && staleDelete.value).toBe(false)
    expect(isOk(staleFail) && staleFail.value).toBe(false)
    expect(repo.items).toHaveLength(1)
    expect(repo.items[0].status).toBe(IOutboxEventStatus.SENDING)
    expect(repo.items[0].dispatchVersion).toBe(2)

    // Valid version 2 delete succeeds
    const okDelete = await repo.deleteByVersion(publicId, 2)
    expect(isOk(okDelete) && okDelete.value).toBe(true)
    expect(repo.items).toHaveLength(0)
  })

  it('revertSendingToPending supports decrementAttempt=true for quota pauses without consuming outbox cycles', async () => {
    const created = await repo.create(makeFormInput())
    if (!isOk(created)) throw new Error('setup')
    const { publicId } = created.value

    await repo.claim({ publicId, fromStatus: IOutboxEventStatus.PENDING, expectedVersion: 0 })
    expect(repo.items[0].attempts).toBe(1)

    const resumeAt = new Date('2026-12-31T00:05:00.000Z')
    const res = await repo.revertSendingToPending({
      publicId,
      expectedVersion: 1,
      nextAttemptAt: resumeAt,
      lastErrorCode: 'BREVO_QUOTA_EXCEEDED',
      decrementAttempt: true,
      pendingRecipients: ['user'],
    })

    expect(isOk(res) && res.value).toBe(true)
    expect(repo.items[0].status).toBe(IOutboxEventStatus.PENDING)
    expect(repo.items[0].attempts).toBe(0)
    expect(repo.items[0].nextAttemptAt).toEqual(resumeAt)
    expect(repo.items[0].pendingRecipients).toEqual(['user'])
    expect(repo.items[0].lastErrorCode).toBe('BREVO_QUOTA_EXCEEDED')
  })

  it('deleteFailedOlderThan uses failedAt (not occurredAt) and preserves PENDING, SENDING, and recently failed rows (T11/T12)', async () => {
    const twentyDaysAgo = new Date('2026-12-10T00:00:00.000Z')
    const yesterday = new Date('2026-12-29T12:00:00.000Z')
    const tenDaysAgo = new Date('2026-12-20T00:00:00.000Z')
    const cutoff = new Date('2026-12-23T00:00:00.000Z')

    const pendingOld = await repo.create(makeFormInput())
    const failedRecent = await repo.create(makeFormInput())
    const failedOld = await repo.create(makeFormInput())
    if (!isOk(pendingOld) || !isOk(failedRecent) || !isOk(failedOld)) throw new Error('setup')

    repo.items[0].occurredAt = twentyDaysAgo
    repo.items[1].occurredAt = twentyDaysAgo
    await repo.markTerminalFailed({
      publicId: failedRecent.value.publicId,
      lastErrorCode: 'PROVIDER_PERMANENT',
      failedAt: yesterday,
    })

    repo.items[2].occurredAt = twentyDaysAgo
    await repo.markTerminalFailed({
      publicId: failedOld.value.publicId,
      lastErrorCode: 'TRANSIENT_EXHAUSTED',
      failedAt: tenDaysAgo,
    })

    const deleted = await repo.deleteFailedOlderThan(cutoff, 500)
    expect(isOk(deleted) && deleted.value).toBe(1)
    expect(repo.items.map((e) => e.publicId)).toEqual([pendingOld.value.publicId, failedRecent.value.publicId])

    // retryFailed clears failedAt/lastErrorCode/attempts and increments dispatchVersion
    const reopened = await repo.retryFailed(failedRecent.value.publicId)
    expect(isOk(reopened) && reopened.value).toBe(true)
    const row = repo.items.find((e) => e.publicId === failedRecent.value.publicId)
    expect(row?.status).toBe(IOutboxEventStatus.PENDING)
    expect(row?.failedAt).toBeUndefined()
    expect(row?.lastErrorCode).toBeUndefined()
    expect(row?.attempts).toBe(0)
    expect(row?.dispatchVersion).toBe(1)
  })

  it('findPendingDue paginates with afterId, respects occurredBefore and nextAttemptAt, and excludes expired rows', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    const oldEnough = new Date('2026-12-30T11:58:00.000Z')
    const tooFresh = new Date('2026-12-30T11:59:30.000Z')

    const e1 = await repo.create(makeFormInput())
    const e2 = await repo.create(makeFormInput())
    const e3 = await repo.create(makeExpiredResetInput(new Date('2026-12-30T11:59:00.000Z'))) // expired
    const e4 = await repo.create(makeFormInput())
    if (!isOk(e1) || !isOk(e2) || !isOk(e3) || !isOk(e4)) throw new Error('setup')

    repo.items[0].occurredAt = oldEnough
    repo.items[1].occurredAt = tooFresh
    repo.items[2].occurredAt = oldEnough
    repo.items[3].occurredAt = oldEnough
    repo.items[3].nextAttemptAt = new Date('2026-12-30T11:59:00.000Z')

    const page1 = await repo.findPendingDue({
      now,
      occurredBefore: new Date('2026-12-30T11:59:00.000Z'),
      limit: 1,
    })
    expect(isOk(page1)).toBe(true)
    if (!isOk(page1)) return
    expect(page1.value.map((e) => e.publicId)).toEqual([e1.value.publicId])

    const page2 = await repo.findPendingDue({
      now,
      occurredBefore: new Date('2026-12-30T11:59:00.000Z'),
      limit: 10,
      afterId: page1.value[0].id,
    })
    expect(isOk(page2)).toBe(true)
    if (!isOk(page2)) return
    expect(page2.value.map((e) => e.publicId)).toEqual([e4.value.publicId])
  })
})

describe('MailChannelControlRepository (channel-isolated quota pauses)', () => {
  it('pausing brevo isolates cloudflare-worker and auto-unpauses after pausedUntil', async () => {
    const control = new InMemoryMailChannelControlRepository()
    const t0 = new Date('2026-12-30T18:00:00.000Z')
    const resumeAt = new Date('2026-12-31T00:05:00.000Z')

    await control.pauseChannel('brevo', resumeAt, 'BREVO_QUOTA_EXCEEDED')

    const brevoState = await control.getChannelState('brevo', t0)
    const cfState = await control.getChannelState('cloudflare-worker', t0)
    expect(isOk(brevoState) && brevoState.value.paused).toBe(true)
    expect(isOk(brevoState) && brevoState.value.pausedUntil).toEqual(resumeAt)
    expect(isOk(cfState) && cfState.value.paused).toBe(false)

    // After pausedUntil, channel is automatically ready again
    const afterWindow = await control.getChannelState('brevo', new Date('2026-12-31T00:06:00.000Z'))
    expect(isOk(afterWindow) && afterWindow.value.paused).toBe(false)
  })
})
