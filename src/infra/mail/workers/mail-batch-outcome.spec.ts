import { describe, it, expect, vi } from 'vitest'
import {
  classifySendFailure,
  deleteEventSafely,
  markTerminalFailedSafely,
  partitionBatchAttempts,
  resolveMailChannel,
  resolveRecipientKey,
  revertToPendingSafely,
  type RecipientSendAttempt,
} from './mail-batch-outcome'
import type { IMailJobData } from '@infra/mail/interfaces/mail-job-data.interface'
import { IOutboxEventStatus, type IOutboxRepository } from '@infra/outbox/repositories/outbox-repository.interface'
import { OUTBOX_ERROR_CODES } from '@infra/outbox/policies/outbox-retry-policy'
import { ok, err } from '@common/utils/result'
import { InfrastructureError } from '@common/errors/infrastructure-error'

class RepoError extends InfrastructureError {
  constructor() {
    super({ code: 'REPO_ERR', message: 'repo failed' })
  }
}

const baseEmail: IMailJobData = {
  to: 'user@example.com',
  subject: 'Hello',
  message: 'Body',
  html: '<p>Body</p>',
}

describe('mail-batch-outcome', () => {
  describe('resolveRecipientKey & resolveMailChannel', () => {
    it('resolves explicit recipientKey or falls back to email.to', () => {
      expect(resolveRecipientKey(baseEmail)).toBe('user@example.com')
      expect(resolveRecipientKey({ ...baseEmail, recipientKey: 'user' })).toBe('user')
    })

    it('resolves explicit channel or defaults to brevo', () => {
      expect(resolveMailChannel(baseEmail)).toBe('brevo')
      expect(resolveMailChannel({ ...baseEmail, channel: 'cloudflare-worker' })).toBe('cloudflare-worker')
    })
  })

  describe('classifySendFailure', () => {
    it('classifies provider quota errors as quota_paused with computed resumeAt', () => {
      const now = new Date('2026-12-30T12:00:00.000Z')
      const quotaErr = Object.assign(new Error('quota'), { isQuotaExceeded: true, retryAfterMs: 60_000 })

      const result = classifySendFailure(baseEmail, quotaErr, () => false, now)

      expect(result).toEqual({
        email: baseEmail,
        recipientKey: 'user@example.com',
        channel: 'brevo',
        kind: 'quota_paused',
        error: quotaErr,
        resumeAt: new Date('2026-12-30T12:01:00.000Z'),
      })
    })

    it('classifies permanent and transient errors accurately', () => {
      const permErr = new Error('550')
      const transErr = new Error('503')

      expect(classifySendFailure(baseEmail, permErr, () => true)).toEqual({
        email: baseEmail,
        recipientKey: 'user@example.com',
        channel: 'brevo',
        kind: 'permanent',
        error: permErr,
      })

      expect(classifySendFailure(baseEmail, transErr, () => false)).toEqual({
        email: baseEmail,
        recipientKey: 'user@example.com',
        channel: 'brevo',
        kind: 'transient',
        error: transErr,
      })
    })
  })

  describe('partitionBatchAttempts', () => {
    const makeAttempt = (
      kind: RecipientSendAttempt['kind'],
      overrides?: Partial<RecipientSendAttempt>,
    ): RecipientSendAttempt => ({
      email: baseEmail,
      recipientKey: 'user',
      channel: 'brevo',
      kind,
      ...overrides,
    })

    it('buckets sent and skipped under succeeded and tracks earliest quota_paused resumeAt', () => {
      const tEarlier = new Date('2026-12-30T12:15:00.000Z')
      const tLater = new Date('2026-12-30T13:00:00.000Z')
      const tIgnored = new Date('2026-12-30T11:00:00.000Z')

      const partition = partitionBatchAttempts([
        makeAttempt('sent', { resumeAt: tIgnored }),
        makeAttempt('skipped'),
        makeAttempt('quota_paused', { resumeAt: tLater }),
        makeAttempt('quota_paused', { resumeAt: undefined }),
        makeAttempt('quota_paused', { resumeAt: tEarlier }),
        makeAttempt('permanent'),
        makeAttempt('transient', { resumeAt: tIgnored }),
      ])

      expect(partition.succeeded).toHaveLength(2)
      expect(partition.quotaPaused).toHaveLength(3)
      expect(partition.permanent).toHaveLength(1)
      expect(partition.transient).toHaveLength(1)
      expect(partition.earliestResumeAt).toBe(tEarlier)
    })

    it('keeps earliest resumeAt when later or equal-timestamp quota_paused attempts follow', () => {
      const tFirst = new Date('2026-12-30T12:00:00.000Z')
      const tEqualSecond = new Date('2026-12-30T12:00:00.000Z')
      const tLater = new Date('2026-12-30T14:00:00.000Z')

      const partition = partitionBatchAttempts([
        makeAttempt('quota_paused', { resumeAt: tFirst }),
        makeAttempt('quota_paused', { resumeAt: tEqualSecond }),
        makeAttempt('quota_paused', { resumeAt: tLater }),
        makeAttempt('quota_paused', { resumeAt: undefined }),
      ])

      expect(partition.earliestResumeAt).toBe(tFirst)
    })

    it('ignores resumeAt on non-quota_paused items and returns null when no quota_paused has resumeAt', () => {
      const partition = partitionBatchAttempts([
        makeAttempt('transient', { resumeAt: new Date('2026-12-30T12:00:00.000Z') }),
        makeAttempt('quota_paused', { resumeAt: undefined }),
      ])

      expect(partition.earliestResumeAt).toBeNull()
    })
  })

  describe('deleteEventSafely', () => {
    it('uses deleteByVersion when dispatchVersion is defined and repo supports it', async () => {
      const expected = ok('deleted-by-version')
      const repo = {
        delete: vi.fn().mockResolvedValue(ok('deleted-legacy')),
        deleteByVersion: vi.fn().mockResolvedValue(expected),
      } as unknown as IOutboxRepository

      const res = await deleteEventSafely(repo, 'evt-1', 0)

      expect(res).toBe(expected)
      expect(repo.deleteByVersion).toHaveBeenCalledWith('evt-1', 0)
      expect(repo.delete).not.toHaveBeenCalled()
    })

    it('falls back to delete when dispatchVersion is undefined or deleteByVersion is absent', async () => {
      const expected = ok('deleted-legacy')
      const repoWithMethod = {
        delete: vi.fn().mockResolvedValue(expected),
        deleteByVersion: vi.fn(),
      } as unknown as IOutboxRepository

      expect(await deleteEventSafely(repoWithMethod, 'evt-1', undefined)).toBe(expected)
      expect(repoWithMethod.delete).toHaveBeenCalledWith('evt-1')
      expect(repoWithMethod.deleteByVersion).not.toHaveBeenCalled()

      const repoWithoutMethod = {
        delete: vi.fn().mockResolvedValue(expected),
      } as unknown as IOutboxRepository

      expect(await deleteEventSafely(repoWithoutMethod, 'evt-2', 3)).toBe(expected)
      expect(repoWithoutMethod.delete).toHaveBeenCalledWith('evt-2')
    })
  })

  describe('markTerminalFailedSafely', () => {
    it('uses markTerminalFailed with mapped params when available', async () => {
      const expected = ok(true)
      const repo = {
        markTerminalFailed: vi.fn().mockResolvedValue(expected),
        updateStatus: vi.fn(),
      } as unknown as IOutboxRepository

      const res = await markTerminalFailedSafely(
        repo,
        {
          publicId: 'evt-1',
          dispatchVersion: 4,
          fromStatus: IOutboxEventStatus.SENDING,
          lastErrorCode: OUTBOX_ERROR_CODES.PROVIDER_PERMANENT,
          permanentRecipientKeys: ['user'],
          pendingRecipients: [],
        },
        IOutboxEventStatus.FAILED,
      )

      expect(res).toBe(expected)
      expect(repo.markTerminalFailed).toHaveBeenCalledWith({
        publicId: 'evt-1',
        expectedVersion: 4,
        fromStatus: IOutboxEventStatus.SENDING,
        lastErrorCode: OUTBOX_ERROR_CODES.PROVIDER_PERMANENT,
        permanentRecipientKeys: ['user'],
        pendingRecipients: [],
      })
      expect(repo.updateStatus).not.toHaveBeenCalled()
    })

    it('falls back to updateStatus when markTerminalFailed is absent', async () => {
      const expected = ok(undefined)
      const repo = {
        updateStatus: vi.fn().mockResolvedValue(expected),
      } as unknown as IOutboxRepository

      const res = await markTerminalFailedSafely(
        repo,
        { publicId: 'evt-1', lastErrorCode: OUTBOX_ERROR_CODES.PROVIDER_PERMANENT },
        IOutboxEventStatus.FAILED,
      )

      expect(res).toBe(expected)
      expect(repo.updateStatus).toHaveBeenCalledWith('evt-1', IOutboxEventStatus.FAILED)
    })
  })

  describe('revertToPendingSafely', () => {
    it('uses revertSendingToPending with default and custom lastErrorCode when dispatchVersion is defined', async () => {
      const expected = ok(true)
      const nextAttemptAt = new Date('2026-12-30T12:05:00.000Z')
      const repo = {
        revertSendingToPending: vi.fn().mockResolvedValue(expected),
        updateStatus: vi.fn(),
        updatePendingRecipients: vi.fn(),
      } as unknown as IOutboxRepository

      const res = await revertToPendingSafely(
        repo,
        {
          publicId: 'evt-1',
          dispatchVersion: 2,
          nextAttemptAt,
          pendingRecipients: ['user'],
        },
        IOutboxEventStatus.PENDING,
      )

      expect(res).toBe(expected)
      expect(repo.revertSendingToPending).toHaveBeenCalledWith({
        publicId: 'evt-1',
        dispatchVersion: 2,
        expectedVersion: 2,
        nextAttemptAt,
        lastErrorCode: OUTBOX_ERROR_CODES.TRANSIENT_RETRY,
        pendingRecipients: ['user'],
      })
      expect(repo.updateStatus).not.toHaveBeenCalled()
    })

    it('falls back to updateStatus when dispatchVersion is undefined even if revertSendingToPending exists', async () => {
      const expected = ok(undefined)
      const repo = {
        revertSendingToPending: vi.fn(),
        updateStatus: vi.fn().mockResolvedValue(expected),
        updatePendingRecipients: vi.fn(),
      } as unknown as IOutboxRepository

      const res = await revertToPendingSafely(
        repo,
        { publicId: 'evt-1', dispatchVersion: undefined, nextAttemptAt: null },
        IOutboxEventStatus.PENDING,
      )

      expect(res).toBe(expected)
      expect(repo.revertSendingToPending).not.toHaveBeenCalled()
      expect(repo.updateStatus).toHaveBeenCalledWith('evt-1', IOutboxEventStatus.PENDING)
      expect(repo.updatePendingRecipients).not.toHaveBeenCalled()
    })

    it('returns updateStatus error immediately without calling updatePendingRecipients', async () => {
      const failure = err(new RepoError())
      const repo = {
        updateStatus: vi.fn().mockResolvedValue(failure),
        updatePendingRecipients: vi.fn(),
      } as unknown as IOutboxRepository

      const res = await revertToPendingSafely(
        repo,
        { publicId: 'evt-1', nextAttemptAt: null, pendingRecipients: ['user'] },
        IOutboxEventStatus.PENDING,
      )

      expect(res).toBe(failure)
      expect(repo.updatePendingRecipients).not.toHaveBeenCalled()
    })

    it('updates pendingRecipients after updateStatus succeeds when pendingRecipients is provided', async () => {
      const pendingRes = ok('updated-pending')
      const repo = {
        updateStatus: vi.fn().mockResolvedValue(ok(undefined)),
        updatePendingRecipients: vi.fn().mockResolvedValue(pendingRes),
      } as unknown as IOutboxRepository

      const res = await revertToPendingSafely(
        repo,
        { publicId: 'evt-1', dispatchVersion: 1, nextAttemptAt: null, pendingRecipients: ['user'] },
        IOutboxEventStatus.PENDING,
      )

      expect(res).toBe(pendingRes)
      expect(repo.updateStatus).toHaveBeenCalledWith('evt-1', IOutboxEventStatus.PENDING)
      expect(repo.updatePendingRecipients).toHaveBeenCalledWith('evt-1', ['user'])
    })
  })
})
