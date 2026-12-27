import { ok, err, isErr, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { logger } from '@infra/logger'
import { captureError } from '@infra/sentry/capture'
import {
  collectMetricsMarketingSignupOutcome,
  collectMetricsMarketingSignupRetry,
} from '@infra/metrics/marketing-metrics'
import { ConstantContactError } from '@infra/providers/constant-contact/errors/constant-contact-error'
import type {
  ContactLookup,
  SignUpRequest,
  SignUpResult,
} from '@infra/providers/constant-contact/constant-contact-api-client'
import { settleExistingContact } from '@modules/marketing/domain/existing-contact'
import { evaluateMarketingSignup } from '@modules/marketing/domain/marketing-signup-eligibility'
import {
  crashWaitsMs,
  decideAfterFailure,
  MAX_TRIES,
  outagePauseMs,
} from '@modules/marketing/domain/signup-retry-policy'
import {
  DueSignup,
  FinalStatus,
  LeasedSignup,
  MarketingConsentRepository,
} from '@modules/marketing/repositories/marketing-consent-repository.interface'
import { MarketingQueueControlRepository } from '@modules/marketing/repositories/marketing-queue-control-repository.interface'
import { OUTAGE, pauseMarketingQueue } from './pause-marketing-queue'

type CtctResult<T> = Promise<Result<T, ConstantContactError>>

export type SyncOutcome =
  | { kind: 'finished'; status: FinalStatus }
  /** Back to waiting; the worker has been asked to return when it is due. */
  | { kind: 'waiting' }
  /** The whole queue is closed. `remainingMs: null` = until someone resumes it. */
  | { kind: 'paused'; remainingMs: number | null }
  | { kind: 'nothing_to_do' }
  /** Sync is off: the signup waits, untouched. */
  | { kind: 'disabled' }
  | { kind: 'store_error' }

export interface SyncMarketingSignupDeps {
  listId: string
  consents: MarketingConsentRepository
  control: MarketingQueueControlRepository
  tokens: { getAccessToken(): CtctResult<string>; invalidate(token: string): void }
  api: {
    signUp(accessToken: string, request: SignUpRequest): CtctResult<SignUpResult>
    findContact(accessToken: string, email: string, listId: string): CtctResult<ContactLookup>
  }
  preflight: { verify(accessToken: string): CtctResult<void> }
  /** Asks the queue to look at this signup when it is due. Never throws; the sweep covers a lost ring. */
  ring(signup: DueSignup): Promise<unknown>
  /** This process is shutting down: stop between requests instead of being killed mid-try. */
  stopping: () => boolean
  now: () => number
  random: () => number
}

/** With requests capped at 8 s, a try ends well inside its 2-minute loan. */
const MAX_TRY_MS = 90_000
/** A signup rung this much early (clocks differ slightly between machines) is rung again this much late. */
const CLOCK_MARGIN_MS = 1_000

interface Ending {
  status: FinalStatus
  reason: string
  httpStatus: number | null
}

/**
 * Delivers one signup to Constant Contact: borrow it, make sure the person has not
 * unsubscribed since, sign them up, record the result. Everything about it is
 * re-read here, so being called twice, late or for nothing is harmless.
 */
export class SyncMarketingSignupUseCase {
  constructor(private readonly deps: SyncMarketingSignupDeps) {}

  async execute(publicId: string): Promise<SyncOutcome> {
    const gate = await this.deps.control.gate()
    if (isErr(gate)) return this.storeError(publicId, gate.error)
    if (!gate.value.open) return this.comeBackAfterPause(publicId, gate.value.remainingMs)

    const claim = await this.deps.consents.claim(publicId, crashWaitsMs())
    if (isErr(claim)) return this.storeError(publicId, claim.error)
    if (claim.value.claimed) return this.process(claim.value.signup)

    if (claim.value.reason === 'nothing_to_do') return { kind: 'nothing_to_do' }
    // Never the same moment as the current job, or BullMQ would drop it as a duplicate.
    const nextAttemptAt = new Date(claim.value.nextAttemptAt.getTime() + CLOCK_MARGIN_MS)
    await this.deps.ring({ publicId, nextAttemptAt })
    return { kind: 'waiting' }
  }

  private async process(signup: LeasedSignup): Promise<SyncOutcome> {
    const refused = refuseBeforeSending(signup, this.deps.listId)
    if (refused) return this.finish(signup, { status: 'DEAD', reason: refused, httpStatus: null })

    const delivered = await this.deliver(signup, this.deps.now())
    if (isErr(delivered)) return this.fail(signup, delivered.error)

    await this.deps.control.recordSuccess()
    return this.finish(signup, delivered.value)
  }

  private async deliver(signup: LeasedSignup, startedAt: number): CtctResult<Ending> {
    const listVerified = await this.request(startedAt, (token) => this.deps.preflight.verify(token))
    if (isErr(listVerified)) return listVerified

    const contact = await this.request(startedAt, (token) =>
      this.deps.api.findContact(token, signup.email, signup.listId),
    )
    if (isErr(contact)) return contact

    const settled = settleExistingContact(contact.value, signup.consentedAt)
    return settled ? ok({ ...settled, httpStatus: null }) : this.signUp(signup, startedAt)
  }

  private async signUp(signup: LeasedSignup, startedAt: number): CtctResult<Ending> {
    const signedUp = await this.request(startedAt, (token) => this.deps.api.signUp(token, signUpRequest(signup)))
    if (isErr(signedUp)) return signedUp

    const { outcome, actionConflict } = signedUp.value
    if (actionConflict) {
      logger.warn({ signupId: signup.publicId, outcome }, 'Constant Contact: action diverge do status')
    }
    return ok({ status: 'SUCCEEDED', reason: outcome, httpStatus: outcome === 'created' ? 201 : 200 })
  }

  /** One request, unless time is up. */
  private async request<T>(startedAt: number, send: (accessToken: string) => CtctResult<T>): CtctResult<T> {
    if (this.deps.stopping()) return err(new ConstantContactError('shutting_down'))
    if (this.deps.now() - startedAt >= MAX_TRY_MS) return err(new ConstantContactError('timeout'))

    const token = await this.deps.tokens.getAccessToken()
    if (isErr(token)) return token
    const sent = await send(token.value)
    return isTokenRefused(sent) ? this.repeatWithNewToken(token.value, send) : sent
  }

  /** Once only: a second refusal is not about the token's age. */
  private async repeatWithNewToken<T>(refused: string, send: (accessToken: string) => CtctResult<T>): CtctResult<T> {
    this.deps.tokens.invalidate(refused)
    const renewed = await this.deps.tokens.getAccessToken()
    if (isErr(renewed)) return renewed
    const sent = await send(renewed.value)
    return isTokenRefused(sent) ? err(new ConstantContactError('unauthorized', { httpStatus: 401 })) : sent
  }

  private async fail(signup: LeasedSignup, error: ConstantContactError): Promise<SyncOutcome> {
    const httpStatus = error.httpStatus ?? null
    const decision = decideAfterFailure(error, { tries: signup.tries, random: this.deps.random })

    switch (decision.kind) {
      case 'dead':
        return this.giveUp(signup, { ...decision, httpStatus })
      case 'pause': {
        await pauseMarketingQueue(this.deps.control, decision.reason, decision.pauseMs)
        await this.putBack(signup, { ...decision, delayMs: decision.pauseMs, httpStatus, countsAsTry: false })
        return { kind: 'paused', remainingMs: decision.pauseMs }
      }
      case 'put_back':
        return this.putBack(signup, { ...decision, httpStatus, countsAsTry: false })
      case 'retry':
        return this.retryLater(signup, { ...decision, httpStatus })
    }
  }

  private async giveUp(
    signup: LeasedSignup,
    { reason, httpStatus, outage }: { reason: string; httpStatus: number | null; outage: boolean },
  ): Promise<SyncOutcome> {
    // A refusal is still an answer: Constant Contact is up.
    await (outage ? this.countOutage() : this.deps.control.recordSuccess())
    return this.finish(signup, { status: 'DEAD', reason, httpStatus })
  }

  private async retryLater(
    signup: LeasedSignup,
    wait: { delayMs: number; reason: string; httpStatus: number | null },
  ): Promise<SyncOutcome> {
    const outageMs = await this.countOutage()
    const waiting = await this.putBack(signup, { ...wait, countsAsTry: true })
    return outageMs === null ? waiting : { kind: 'paused', remainingMs: outageMs }
  }

  /** Counts a provider failure across all workers; enough in a row and everybody rests. */
  private async countOutage(): Promise<number | null> {
    const failures = await this.deps.control.recordFailure()
    const pauseMs = isErr(failures) ? null : outagePauseMs(failures.value)
    if (pauseMs !== null) await pauseMarketingQueue(this.deps.control, OUTAGE, pauseMs)
    return pauseMs
  }

  private async putBack(
    signup: LeasedSignup,
    wait: { delayMs: number; reason: string; httpStatus: number | null; countsAsTry: boolean },
  ): Promise<SyncOutcome> {
    const { delayMs, reason, httpStatus, countsAsTry } = wait
    const due = await this.deps.consents.release(signup, { delayMs, reason, httpStatus, countsAsTry })
    if (isErr(due)) return this.storeError(signup.publicId, due.error)
    if (!due.value) return { kind: 'nothing_to_do' }

    collectMetricsMarketingSignupRetry?.inc({ reason })
    logger.info({ signupId: signup.publicId, reason, tries: signup.tries, delayMs }, 'Inscrição volta a esperar')
    await this.deps.ring(due.value)
    return { kind: 'waiting' }
  }

  private async finish(signup: LeasedSignup, ending: Ending): Promise<SyncOutcome> {
    const saved = await this.deps.consents.finish(signup, ending)
    if (isErr(saved)) return this.storeError(signup.publicId, saved.error)
    // Another worker holds it now; its lookup will find what this one did.
    if (!saved.value) return { kind: 'nothing_to_do' }

    const { status, reason, httpStatus } = ending
    const outcome = status.toLowerCase()
    collectMetricsMarketingSignupOutcome?.inc({ outcome, reason })
    logger.info(
      { signupId: signup.publicId, outcome, reason, tries: signup.tries, httpStatus },
      'Inscrição de marketing finalizada',
    )
    if (status === 'DEAD') {
      captureError(new Error('Inscrição de marketing desistiu'), { signupId: signup.publicId, reason })
    }
    return { kind: 'finished', status }
  }

  private async comeBackAfterPause(publicId: string, remainingMs: number | null): Promise<SyncOutcome> {
    if (remainingMs !== null) {
      await this.deps.ring({ publicId, nextAttemptAt: new Date(this.deps.now() + remainingMs) })
    }
    return { kind: 'paused', remainingMs }
  }

  private storeError(publicId: string, error: AppError): SyncOutcome {
    logger.error({ signupId: publicId, error }, 'Falha ao ler/gravar inscrição de marketing')
    captureError(error, { signupId: publicId })
    return { kind: 'store_error' }
  }
}

function isTokenRefused(result: Result<unknown, ConstantContactError>): boolean {
  return isErr(result) && result.error.reason === 'access_token_rejected'
}

/** Reasons to give up without asking Constant Contact anything. */
function refuseBeforeSending(signup: LeasedSignup, listId: string): string | null {
  // Only a worker that dies mid-try gets here: a failure it could record ends at MAX_TRIES.
  if (signup.tries > MAX_TRIES) return 'worker_crashed'
  if (signup.listId !== listId) return 'list_changed'

  const decision = evaluateMarketingSignup({
    marketingOptIn: true,
    email: signup.email,
    name: signup.firstName,
    lastName: signup.lastName,
  })
  return decision.eligible ? null : decision.reason
}

function signUpRequest(signup: LeasedSignup): SignUpRequest {
  return {
    email: signup.email,
    listId: signup.listId,
    ...(signup.firstName && { firstName: signup.firstName }),
    ...(signup.lastName && { lastName: signup.lastName }),
  }
}
