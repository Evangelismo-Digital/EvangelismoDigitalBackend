/**
 * Operator command for the e-mails that failed for good and for the suppressed addresses.
 *
 *   npm run outbox:triage -- list            # local
 *   node dist/outbox-triage.js list          # inside the production container
 */
import { makeOutboxRepository } from '../src/infra/outbox/factories/make-outbox-repository'
import {
  listFailedOutboxEvents,
  purgeFailedOutboxEvents,
  retryAllFailedOutboxEvents,
  retryFailedOutboxEvent,
} from '../src/infra/outbox/jobs/outbox-triage'
import { PrismaEmailSuppressionRepository } from '../src/infra/mail/repositories/prisma-email-suppression.repository'
import { closeOutboxDispatchQueue } from '../src/infra/outbox/queue/outbox-dispatch-queue'
import type { AppError } from '../src/common/errors/app-error'
import { isErr, type Result } from '../src/common/utils/result'

const USAGE = `Uso: outbox-triage <comando>

  list                    e-mails que falharam de vez (até 50, sem dados pessoais)
  retry <publicId>        envia de novo um deles
  retry-all               reabre todos; saem aos poucos, pelo ciclo de recuperação
  purge-failed [dias]     apaga os que falharam há mais de N dias (padrão: 7)
  suppressed              endereços que não recebem e-mail, com o motivo
  unsuppress <e-mail>     volta a permitir um endereço`

const DAY_MS = 24 * 60 * 60 * 1_000
const DEFAULT_PURGE_DAYS = 7

class UsageError extends Error {}

function orFail<T>(action: string, result: Result<T, AppError>): T {
  if (isErr(result)) throw new Error(`Falha ao ${action}: ${result.error.message}`)
  return result.value
}

const outbox = makeOutboxRepository()
const suppressions = new PrismaEmailSuppressionRepository()

async function list(): Promise<void> {
  const events = orFail('listar eventos FAILED', await listFailedOutboxEvents(outbox))
  console.log(`Eventos FAILED encontrados (${events.length}):`)
  console.table(events)
}

const RETRY_MESSAGES = {
  queued: 'reaberto e enfileirado: o worker envia agora.',
  waiting: 'reaberto. A fila não respondeu, então o ciclo de recuperação envia em um ou dois minutos.',
  not_failed: 'não encontrado em status FAILED.',
}

async function retry(publicId?: string): Promise<void> {
  if (!publicId) throw new UsageError('Informe o publicId do evento.')
  const outcome = orFail('reabrir o evento', await retryFailedOutboxEvent(outbox, publicId))
  console.log(`Evento ${publicId} ${RETRY_MESSAGES[outcome]}`)
  if (outcome === 'not_failed') process.exitCode = 1
}

async function retryAll(): Promise<void> {
  const count = orFail('reabrir eventos FAILED', await retryAllFailedOutboxEvents(outbox))
  console.log(`${count} eventos reabertos. O ciclo de recuperação os envia aos poucos.`)
}

async function purgeFailed(value = String(DEFAULT_PURGE_DAYS)): Promise<void> {
  const days = Number(value)
  if (!Number.isInteger(days) || days < 1) throw new UsageError('O número de dias deve ser um inteiro a partir de 1.')
  const cutoff = new Date(Date.now() - days * DAY_MS)
  const count = orFail('apagar eventos FAILED', await purgeFailedOutboxEvents(outbox, cutoff))
  console.log(`${count} eventos que falharam há mais de ${days} dias foram apagados.`)
}

async function listSuppressed(): Promise<void> {
  const entries = orFail('listar endereços suprimidos', await suppressions.list(200))
  console.log(`Endereços suprimidos (${entries.length}, até 200):`)
  console.table(entries)
}

async function unsuppress(email?: string): Promise<void> {
  if (!email) throw new UsageError('Informe o e-mail.')
  const removed = orFail('remover o endereço', await suppressions.remove(email))
  console.log(
    removed
      ? 'Endereço liberado. Se a Brevo também o bloqueia, remova-o lá: Transactional > Blocked contacts.'
      : 'Esse endereço não está na lista.',
  )
  if (!removed) process.exitCode = 1
}

const COMMANDS = new Map<string, (argument?: string) => Promise<void>>([
  ['list', list],
  ['retry', retry],
  ['retry-all', retryAll],
  ['purge-failed', purgeFailed],
  ['suppressed', listSuppressed],
  ['unsuppress', unsuppress],
])

async function main(): Promise<void> {
  const [action = 'list', argument] = process.argv.slice(2)
  const command = COMMANDS.get(action)
  if (!command) throw new UsageError(`Comando desconhecido: ${action}`)

  try {
    await command(argument)
  } finally {
    await closeOutboxDispatchQueue()
  }
}

// Explicit: the application's database pool keeps idle connections, and with them the process, open.
void main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    if (error instanceof UsageError) console.error(USAGE)
    process.exitCode = 1
  })
  .finally(() => {
    process.exit()
  })
