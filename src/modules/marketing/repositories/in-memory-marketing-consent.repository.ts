import { randomUUID } from 'node:crypto'
import { ok, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import {
  ClaimResult,
  CreateMarketingConsentInput,
  DueSignup,
  FinalStatus,
  LeasedSignup,
  LEASE_MS,
  MarketingConsentRepository,
  MarketingConsentStatus,
  SignupSummary,
} from './marketing-consent-repository.interface'

export interface InMemorySignup extends CreateMarketingConsentInput {
  publicId: string
  status: MarketingConsentStatus
  consentedAt: Date
  attempts: number
  nextAttemptAt: Date
  leaseUntil: Date | null
  lastReason: string | null
  lastHttpStatus: number | null
  finishedAt: Date | null
}

/** Test double; held to the same contract as the Prisma implementation. */
export class InMemoryMarketingConsentRepository implements MarketingConsentRepository {
  public items: InMemorySignup[] = []

  constructor(private readonly now: () => number = Date.now) {}

  async create(input: CreateMarketingConsentInput): Promise<Result<DueSignup, AppError>> {
    for (const item of this.items) {
      if (item.status === 'PENDING' && item.email === input.email && item.listId === input.listId) {
        this.end(item, { status: 'SUPERSEDED', reason: 'newer_opt_in', httpStatus: null })
      }
    }

    const signup: InMemorySignup = {
      ...input,
      publicId: randomUUID(),
      status: 'PENDING',
      consentedAt: this.at(0),
      attempts: 0,
      nextAttemptAt: this.at(0),
      leaseUntil: null,
      lastReason: null,
      lastHttpStatus: null,
      finishedAt: null,
    }
    this.items.push(signup)
    return ok(due(signup))
  }

  async claim(publicId: string, crashWaitsMs: number[]): Promise<Result<ClaimResult, AppError>> {
    const item = this.items.find((candidate) => candidate.publicId === publicId && !candidate.finishedAt)
    if (!item) return ok({ claimed: false, reason: 'nothing_to_do' })
    if (item.nextAttemptAt.getTime() > this.now()) {
      return ok({ claimed: false, reason: 'not_due', nextAttemptAt: item.nextAttemptAt })
    }

    item.status = 'PROCESSING'
    item.attempts += 1
    const lease = this.at(LEASE_MS)
    item.leaseUntil = lease
    item.nextAttemptAt = new Date(lease.getTime() + crashWaitsMs[Math.min(item.attempts, crashWaitsMs.length) - 1])
    return ok({ claimed: true, signup: leased(item, lease) })
  }

  async finish(
    signup: Pick<LeasedSignup, 'publicId' | 'lease'>,
    outcome: { status: FinalStatus; reason: string; httpStatus: number | null },
  ): Promise<Result<boolean, AppError>> {
    const item = this.held(signup)
    if (!item) return ok(false)

    this.end(item, outcome)
    return ok(true)
  }

  async release(
    signup: Pick<LeasedSignup, 'publicId' | 'lease'>,
    wait: { delayMs: number; reason: string; httpStatus: number | null; countsAsTry: boolean },
  ): Promise<Result<DueSignup | null, AppError>> {
    const item = this.held(signup)
    if (!item) return ok(null)

    item.status = 'PENDING'
    item.leaseUntil = null
    item.nextAttemptAt = this.at(wait.delayMs)
    item.attempts -= wait.countsAsTry ? 0 : 1
    item.lastReason = wait.reason
    item.lastHttpStatus = wait.httpStatus
    return ok(due(item))
  }

  async findDue(limit: number): Promise<Result<DueSignup[], AppError>> {
    return ok(this.dueItems().slice(0, limit).map(due))
  }

  async oldestDueMs(): Promise<Result<number, AppError>> {
    const oldest = this.dueItems().at(0)
    return ok(oldest ? this.now() - oldest.nextAttemptAt.getTime() : 0)
  }

  async list(filter: { status?: MarketingConsentStatus; limit: number }): Promise<Result<SignupSummary[], AppError>> {
    const matching = this.items.filter((item) => !filter.status || item.status === filter.status)
    return ok(matching.slice(0, filter.limit).map(summarize))
  }

  async revive(target: { publicId: string } | 'all_dead', limit: number): Promise<Result<DueSignup[], AppError>> {
    const dead = this.items
      .filter((item) => item.status === 'DEAD' && (target === 'all_dead' || item.publicId === target.publicId))
      .slice(0, limit)
    for (const item of dead) {
      Object.assign(item, {
        status: 'PENDING',
        attempts: 0,
        nextAttemptAt: this.at(0),
        finishedAt: null,
        lastReason: 'manual_retry',
      })
    }
    return ok(dead.map(due))
  }

  async eraseFinished(keepMs: Record<FinalStatus, number>, limit: number): Promise<Result<number, AppError>> {
    const erased = this.items
      .filter((item) => item.finishedAt && item.finishedAt.getTime() < this.now() - keepMs[item.status as FinalStatus])
      .slice(0, limit)
    this.items = this.items.filter((item) => !erased.includes(item))
    return ok(erased.length)
  }

  private end(item: InMemorySignup, outcome: { status: FinalStatus; reason: string; httpStatus: number | null }): void {
    item.status = outcome.status
    item.lastReason = outcome.reason
    item.lastHttpStatus = outcome.httpStatus
    item.leaseUntil = null
    item.finishedAt = this.at(0)
  }

  private held({ publicId, lease }: Pick<LeasedSignup, 'publicId' | 'lease'>): InMemorySignup | undefined {
    return this.items.find((item) => item.publicId === publicId && item.leaseUntil?.getTime() === lease.getTime())
  }

  private dueItems(): InMemorySignup[] {
    return this.items
      .filter((item) => !item.finishedAt && item.nextAttemptAt.getTime() <= this.now())
      .sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime())
  }

  private at(offsetMs: number): Date {
    return new Date(this.now() + offsetMs)
  }
}

const due = ({ publicId, nextAttemptAt }: InMemorySignup): DueSignup => ({ publicId, nextAttemptAt })

const leased = (item: InMemorySignup, lease: Date): LeasedSignup => ({
  publicId: item.publicId,
  lease,
  tries: item.attempts,
  email: item.email,
  firstName: item.firstName ?? null,
  lastName: item.lastName ?? null,
  listId: item.listId,
  consentedAt: item.consentedAt,
})

const summarize = (item: InMemorySignup): SignupSummary => ({
  publicId: item.publicId,
  status: item.status,
  tries: item.attempts,
  consentedAt: item.consentedAt,
  nextAttemptAt: item.nextAttemptAt,
  lastReason: item.lastReason,
  lastHttpStatus: item.lastHttpStatus,
})
