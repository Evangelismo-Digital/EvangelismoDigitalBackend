import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import type { IOutboxEvent } from '@infra/outbox/repositories/outbox-repository.interface'

export type RecoveryClass = 'pending' | 'stuck'

/** Expiring events have their own cursor: looking only at them must not skip the others. */
export type RecoveryCursorKey = RecoveryClass | `${RecoveryClass}:expiring`

interface CursorStore {
  get(key: RecoveryCursorKey): Promise<number | undefined>
  set(key: RecoveryCursorKey, lastId: number | undefined): Promise<void>
}

interface Page {
  readonly limit: number
  readonly afterId: number | undefined
  readonly onlyExpiring: boolean
}

/** One page of candidates, and how far the cycle got in it: the next cycle goes on from there. */
export class CandidateQueue {
  private position = 0

  private constructor(
    private readonly key: RecoveryCursorKey,
    private readonly events: IOutboxEvent[],
  ) {}

  static async load(
    cls: RecoveryClass,
    onlyExpiring: boolean,
    cursors: CursorStore,
    fetchPage: (page: Page) => Promise<IOutboxEvent[]>,
  ): Promise<CandidateQueue> {
    const key: RecoveryCursorKey = onlyExpiring ? `${cls}:expiring` : cls
    const limit = OUTBOX_CONSTANTS.RECOVERY.INSPECT_LIMIT_PER_CLASS
    return new CandidateQueue(key, await fetchPage({ limit, afterId: await cursors.get(key), onlyExpiring }))
  }

  peek(): IOutboxEvent | undefined {
    return this.events.at(this.position)
  }

  advance(): void {
    this.position += 1
  }

  async saveCursor(cursors: CursorStore): Promise<void> {
    const isLastPage = this.events.length < OUTBOX_CONSTANTS.RECOVERY.INSPECT_LIMIT_PER_CLASS
    if (isLastPage && this.position >= this.events.length) {
      await cursors.set(this.key, undefined)
      return
    }
    if (this.position > 0) await cursors.set(this.key, this.events[this.position - 1].id)
  }
}
