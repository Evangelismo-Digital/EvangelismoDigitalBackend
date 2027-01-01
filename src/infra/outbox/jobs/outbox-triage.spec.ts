import { beforeEach, describe, expect, it, vi } from 'vitest'

const { enqueueOutboxDispatch } = vi.hoisted(() => ({ enqueueOutboxDispatch: vi.fn() }))
vi.mock('@infra/outbox/queue/outbox-dispatch-queue', () => ({ enqueueOutboxDispatch }))

import { InMemoryOutboxRepository } from '@infra/outbox/repositories/in-memory-outbox.repository'
import { IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { anOutboxEvent } from '../../../testing/an-outbox-event'
import {
  listFailedOutboxEvents,
  purgeFailedOutboxEvents,
  retryAllFailedOutboxEvents,
  retryFailedOutboxEvent,
} from './outbox-triage'

const FAILED_AT = new Date('2026-12-30T12:00:00.000Z')
let outbox: InMemoryOutboxRepository

function addFailed(count: number) {
  for (let i = 0; i < count; i++) {
    const id = outbox.items.length + 1
    outbox.items.push(
      anOutboxEvent({ id, publicId: `e${id}`, status: IOutboxEventStatus.FAILED, failedAt: FAILED_AT, attempts: 5 }),
    )
  }
}
const statuses = () => outbox.items.map(({ status }) => status)

beforeEach(() => {
  enqueueOutboxDispatch.mockReset().mockResolvedValue(true)
  outbox = new InMemoryOutboxRepository()
})

describe('list', () => {
  it('shows what an operator needs, and nothing personal', async () => {
    addFailed(1)
    outbox.items[0].lastErrorCode = 'PROVIDER_PERMANENT'
    outbox.items.push(anOutboxEvent({ id: 2, publicId: 'waiting' }))

    const listed = await listFailedOutboxEvents(outbox)

    expect(listed).toEqual({
      success: true,
      value: [
        {
          id: 1,
          publicId: 'e1',
          type: 'FormVisitorEmailRequested',
          status: 'FAILED',
          attempts: 5,
          occurredAt: outbox.items[0].occurredAt,
          failedAt: FAILED_AT,
          expiresAt: undefined,
          lastErrorCode: 'PROVIDER_PERMANENT',
        },
      ],
    })
  })

  it('stops at 50, unless told otherwise', async () => {
    addFailed(60)

    expect(await listFailedOutboxEvents(outbox)).toMatchObject({ value: { length: 50 } })
    expect(await listFailedOutboxEvents(outbox, 2)).toMatchObject({ value: { length: 2 } })
  })

  it('answers the failure of the database', async () => {
    outbox.shouldFailOn.findFailed = true

    expect((await listFailedOutboxEvents(outbox)).success).toBe(false)
  })
})

describe('retry', () => {
  it('reopens the event and tells a worker', async () => {
    addFailed(1)

    expect(await retryFailedOutboxEvent(outbox, 'e1')).toEqual({ success: true, value: 'queued' })

    expect(statuses()).toEqual(['PENDING'])
    expect(enqueueOutboxDispatch).toHaveBeenCalledExactlyOnceWith({ publicId: 'e1' })
  })

  it('says it will take longer when the queue does not answer', async () => {
    addFailed(1)
    enqueueOutboxDispatch.mockResolvedValue(false)

    expect(await retryFailedOutboxEvent(outbox, 'e1')).toEqual({ success: true, value: 'waiting' })
    expect(statuses()).toEqual(['PENDING'])
  })

  it('leaves an event that did not fail alone', async () => {
    outbox.items.push(anOutboxEvent({ publicId: 'waiting' }))

    expect(await retryFailedOutboxEvent(outbox, 'waiting')).toEqual({ success: true, value: 'not_failed' })
    expect(enqueueOutboxDispatch).not.toHaveBeenCalled()
  })

  it('answers the failure of the database', async () => {
    outbox.shouldFailOn.retryFailed = true

    expect((await retryFailedOutboxEvent(outbox, 'e1')).success).toBe(false)
  })
})

describe('retry-all', () => {
  it('reopens every one, beyond the first page, and leaves the sending to the recovery cycle', async () => {
    addFailed(120)

    expect(await retryAllFailedOutboxEvents(outbox)).toEqual({ success: true, value: 120 })

    expect(new Set(statuses())).toEqual(new Set(['PENDING']))
    expect(enqueueOutboxDispatch).not.toHaveBeenCalled()
  })

  it('ends when someone else is reopening the same events', async () => {
    addFailed(3)
    vi.spyOn(outbox, 'retryFailed').mockResolvedValue({ success: true, value: false })

    expect(await retryAllFailedOutboxEvents(outbox)).toEqual({ success: true, value: 0 })
  })

  it.each(['findFailed', 'retryFailed'] as const)('answers the failure of the database on %s', async (operation) => {
    addFailed(1)
    outbox.shouldFailOn[operation] = true

    expect((await retryAllFailedOutboxEvents(outbox)).success).toBe(false)
  })
})

describe('purge-failed', () => {
  it('erases every old failure, however many batches it takes, and no recent one', async () => {
    addFailed(1_001)
    outbox.items[0].failedAt = new Date(FAILED_AT.getTime() + 1)

    expect(await purgeFailedOutboxEvents(outbox, FAILED_AT)).toEqual({ success: true, value: 1_000 })
    expect(outbox.items.map(({ publicId }) => publicId)).toEqual(['e1'])
  })

  it('answers the failure of the database', async () => {
    outbox.shouldFailOn.deleteFailedOlderThan = true

    expect((await purgeFailedOutboxEvents(outbox, FAILED_AT)).success).toBe(false)
  })
})
