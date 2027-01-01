import { abortRace } from '@common/utils/abort-race'

/** With Redis down BullMQ waits instead of failing. Past this, the event is left to the recovery cycle. */
export const ENQUEUE_TIMEOUT_MS = 2_000

export function withEnqueueTimeout<T>(enqueue: Promise<T>): Promise<T> {
  return abortRace(enqueue, AbortSignal.timeout(ENQUEUE_TIMEOUT_MS), () => {
    throw new Error(`Redis did not take the job within ${ENQUEUE_TIMEOUT_MS} ms`)
  })
}
