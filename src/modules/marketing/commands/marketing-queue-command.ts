import { isErr, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import {
  MarketingConsentStatus,
  SignupSummary,
} from '@modules/marketing/repositories/marketing-consent-repository.interface'
import { RingDueDeps, ringDueSignups } from '@modules/marketing/services/keep-marketing-queue-moving.service'

/**
 * `npm run marketing:queue -- <action>`, for operators. Prints ids, states and
 * reason codes; never an address or a name.
 */
export interface MarketingQueueCommandDeps extends RingDueDeps {
  queue: RingDueDeps['queue'] & { unhold(): Promise<void> }
  print(line: string): void
}

const USAGE = 'Uso: list [pending|processing|succeeded|dead|superseded] | retry <id> | retry-dead | pause | resume'
const LIST_LIMIT = 50
const REVIVE_LIMIT = 1_000
const STATUSES = new Map<string | undefined, MarketingConsentStatus | undefined>([
  [undefined, undefined],
  ['pending', 'PENDING'],
  ['processing', 'PROCESSING'],
  ['succeeded', 'SUCCEEDED'],
  ['dead', 'DEAD'],
  ['superseded', 'SUPERSEDED'],
])

type Action = (deps: MarketingQueueCommandDeps, argument: string | undefined) => Promise<boolean>

const ACTIONS = new Map<string | undefined, Action>([
  ['list', list],
  ['retry', (deps, publicId) => (publicId ? retry(deps, { publicId }) : usage(deps))],
  ['retry-dead', (deps) => retry(deps, 'all_dead')],
  ['pause', pause],
  ['resume', resume],
])

/** `false` when the command was not understood, or found nothing to act on. */
export async function runMarketingQueueCommand(
  [action, argument]: string[],
  deps: MarketingQueueCommandDeps,
): Promise<boolean> {
  return (ACTIONS.get(action) ?? usage)(deps, argument)
}

function usage(deps: MarketingQueueCommandDeps): Promise<boolean> {
  deps.print(USAGE)
  return Promise.resolve(false)
}

async function list(deps: MarketingQueueCommandDeps, wanted: string | undefined): Promise<boolean> {
  if (!STATUSES.has(wanted)) return usage(deps)

  const gate = unwrap(await deps.control.gate())
  deps.print(gate.open ? 'Fila aberta' : `Fila pausada: ${gate.reason}${until(gate.remainingMs)}`)

  const signups = unwrap(await deps.consents.list({ status: STATUSES.get(wanted), limit: LIST_LIMIT }))
  signups.forEach((signup) => {
    deps.print(describe(signup))
  })
  deps.print(`${signups.length} inscrição(ões)${signups.length === LIST_LIMIT ? ' (há mais)' : ''}`)
  return true
}

async function retry(deps: MarketingQueueCommandDeps, target: { publicId: string } | 'all_dead'): Promise<boolean> {
  const revived = unwrap(await deps.consents.revive(target, REVIVE_LIMIT))
  deps.print(`${revived.length} inscrição(ões) de volta à fila, com todas as tentativas`)
  await ringDueSignups(deps)
  return target === 'all_dead' || revived.length > 0
}

async function pause(deps: MarketingQueueCommandDeps): Promise<boolean> {
  unwrap(await deps.control.pauseByHand())
  deps.print('Fila pausada. As inscrições continuam sendo salvas; use resume para voltar a entregar')
  return true
}

async function resume(deps: MarketingQueueCommandDeps): Promise<boolean> {
  unwrap(await deps.control.resume())
  await deps.queue.unhold()
  await ringDueSignups(deps)
  deps.print('Fila reaberta')
  return true
}

function describe({ publicId, status, tries, nextAttemptAt, lastReason, lastHttpStatus }: SignupSummary): string {
  const next = status === 'PENDING' || status === 'PROCESSING' ? nextAttemptAt.toISOString() : '-'
  return [publicId, status, `tentativas=${tries}`, `próxima=${next}`, lastReason ?? '-', lastHttpStatus ?? '-'].join(
    '  ',
  )
}

function until(remainingMs: number | null): string {
  return remainingMs === null ? ' (até resume)' : ` (mais ${Math.ceil(remainingMs / 60_000)} min)`
}

function unwrap<T>(result: Result<T, AppError>): T {
  if (isErr(result)) throw result.error
  return result.value
}
