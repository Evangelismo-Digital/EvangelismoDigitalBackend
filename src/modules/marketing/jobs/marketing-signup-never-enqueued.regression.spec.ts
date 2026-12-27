/**
 * Regression — an opted-in submitter was never handed to the marketing queue.
 *
 * What broke: the retry-safe job id was built as `<consent>:<attempt>`. BullMQ
 * refuses any custom job id containing `:` ("Custom Id cannot contain :"), so
 * every `queue.add` threw; `enqueueMarketingSignup` caught it, as it must, and
 * logged a warning the test logger hides. The form still answered 201 and the
 * consent row stayed PENDING — invisible until the recovery sweep re-enqueued
 * it, with the SAME id, and failed the same way. Nobody would ever have been
 * subscribed.
 *
 * Why it mattered: the unit suite mocks BullMQ, so it asserted the id it
 * expected and passed; only the real-Redis e2e saw the job missing. This spec
 * runs BullMQ's own option validation, offline, against the id we generate.
 *
 * Defect: CTCT-SIGNUP-1 (caught mid-implementation, 2026-12-21).
 */
import { describe, expect, it } from 'vitest'
import { Job, Queue } from 'bullmq'
import { marketingSignupJobId } from './marketing-signup-queue'

/** Just enough of a Queue for Job's constructor; validation never touches Redis. */
const offlineQueue = {
  opts: { prefix: 'bull' },
  name: 'marketing-signup-queue',
  qualifiedName: 'bull:marketing-signup-queue',
  keys: {},
  toKey: (type: string) => `bull:marketing-signup-queue:${type}`,
} as unknown as Queue

/** BullMQ's own check, exposed: `validateOptions` is protected on Job. */
class ValidatedJob extends Job {
  validate(): void {
    this.validateOptions(this.asJSON())
  }
}

function bullmqAccepts(jobId: string): void {
  new ValidatedJob(offlineQueue, 'marketing-signup', { publicId: 'x' }, { jobId }).validate()
}

const CONSENT = '01940000-0000-7000-8000-000000000001'

describe('marketing signup job id', () => {
  const jobIdAt = (ms: number) => marketingSignupJobId({ publicId: CONSENT, nextAttemptAt: new Date(ms) })

  it.each([0, 1, 1_797_890_000_000])('is accepted by BullMQ for a signup due at %i', (ms) => {
    expect(() => bullmqAccepts(jobIdAt(ms))).not.toThrow()
  })

  // Counterweight: the fix must not collapse attempts into one id, or a retry
  // added while the first job still exists would be silently deduplicated.
  it('stays distinct per scheduling and keeps the consent id recognisable', () => {
    const ids = [0, 1_797_890_000_000, 1_797_890_030_000].map(jobIdAt)
    expect(new Set(ids).size).toBe(3)
    expect(ids.every((id) => id.startsWith(CONSENT))).toBe(true)
  })

  it('is still rejected by BullMQ when it contains a colon (the check is live)', () => {
    expect(() => bullmqAccepts(`${CONSENT}:1`)).toThrow('Custom Id cannot contain :')
  })
})
