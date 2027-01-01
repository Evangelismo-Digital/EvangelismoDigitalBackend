/**
 * Regression — retrying a failed e-mail sent nothing, and erased it.
 *
 * What broke: an event could carry two e-mails, and it kept a list of the recipients refused
 * for good. "outbox:triage retry" reopened the event without clearing that list, so the worker
 * found nobody left to send to, took that for success and deleted the event. For a form, the
 * other person got the e-mail a second time. And when only one of the two was refused, the
 * event was deleted as delivered as soon as the other went out: that failure left no trace.
 *
 * Now each event is one e-mail. Defects: OUTBOX-RETRY-01 and OUTBOX-RETRY-02 (reproduced
 * before the change, 2026-12-31).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@common/messages/constants/workers/workers', async (original) => {
  const { WORKER_CONSTANTS } = await original<typeof import('@common/messages/constants/workers/workers')>()
  return { WORKER_CONSTANTS: { ...WORKER_CONSTANTS, QUEUE: { ...WORKER_CONSTANTS.QUEUE, BACKOFF_DELAY_MS: 10 } } }
})

import { retryFailedOutboxEvent } from '@infra/outbox/jobs/outbox-triage'
import {
  type DeliveryHarness,
  refusal,
  staffEmail,
  startDeliveryHarness,
  visitorEmail,
} from '../../../testing/delivery-harness'

let delivery: DeliveryHarness

beforeAll(async () => {
  delivery = await startDeliveryHarness()
})
beforeEach(async () => {
  await delivery.reset()
})
afterAll(async () => {
  await delivery.stop()
})

const accepted = { status: 200, body: '{}' }

describe('a form whose visitor e-mail is refused for good', () => {
  async function refusedVisitor() {
    delivery.brevo.answer = () => refusal(400, 'invalid_parameter')
    const visitor = await delivery.save(visitorEmail())
    const staff = await delivery.save(staffEmail())
    await delivery.dispatch(visitor)
    await delivery.dispatch(staff)
    await delivery.untilStatus(staff, 'erased')
    await delivery.untilStatus(visitor, 'FAILED')
    return visitor
  }

  it('keeps that failure for an operator, although the staff got theirs', async () => {
    const visitor = await refusedVisitor()

    expect((await delivery.find(visitor))?.lastErrorCode).toBe('PROVIDER_PERMANENT')
  })

  it('sends it when retried, and the staff are not told twice', async () => {
    const visitor = await refusedVisitor()
    delivery.brevo.answer = () => accepted

    expect(await retryFailedOutboxEvent(delivery.outbox, visitor)).toMatchObject({ value: 'queued' })
    await delivery.untilStatus(visitor, 'erased')

    expect(delivery.brevo.calls).toHaveLength(2)
    expect(delivery.relay.calls).toHaveLength(1)
  })
})

// Counterweight: a retry must not turn a refused e-mail into a delivered one.
it('an e-mail refused again after a retry fails again, instead of vanishing', async () => {
  delivery.relay.answer = () => refusal(422, 'E_VALIDATION_ERROR')
  const staff = await delivery.save(staffEmail())
  await delivery.dispatch(staff)
  await delivery.untilStatus(staff, 'FAILED')

  await retryFailedOutboxEvent(delivery.outbox, staff)
  await vi.waitFor(() => expect(delivery.relay.calls).toHaveLength(2), { timeout: 5_000 })

  await delivery.untilStatus(staff, 'FAILED')
})
