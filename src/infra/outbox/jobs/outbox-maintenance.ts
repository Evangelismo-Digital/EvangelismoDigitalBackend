import { OUTBOX_CONSTANTS } from '@common/messages/constants/outbox/outbox'
import { logger } from '@infra/logger'
import { withDistributedLock } from '@infra/distributed-lock/with-distributed-lock'
import { AppError } from '@common/errors/app-error'
import { Result, isErr, ok } from '@common/utils/result'
import { IOutboxRepository, IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { OUTBOX_LOGS } from '@common/messages/constants/logs/outbox'
import { collectMetricsOutboxMaintenanceDeleted } from '@infra/metrics/outbox-metrics'
import ms from 'ms'

type StatusCount = Partial<Record<IOutboxEventStatus, number>>

/**
 * Varreduras de limpeza da Outbox — propósito diferente da máquina de estados
 * de despacho (OutboxProcessor): aqui só se DELETA, nunca se despacha.
 *
 * - sweepExpiredEvents (5 min): remove eventos com expiresAt vencido. Com a
 *   janela de 15 min do token de reset, um payload expirado (que carrega o
 *   token cru) vive no máximo ~5 min além da expiração.
 * - purgeOldEvents (diária): remove eventos com mais de RETENTION.DAYS dias,
 *   com qualquer status.
 */
export class OutboxMaintenance {
  private readonly LOCK_TTL_MS = OUTBOX_CONSTANTS.LOCK_TTL_MS.DEFAULT

  constructor(private readonly outboxRepository: IOutboxRepository) {}

  async sweepExpiredEvents(): Promise<void> {
    await withDistributedLock({
      lockKey: OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_EXPIRY_SWEEP,
      ttlMs: this.LOCK_TTL_MS,
      work: async (renew) => {
        const now = new Date()
        const deleted = await deleteInBatches('expiry_sweep', renew, (size) =>
          this.outboxRepository.deleteExpired(now, size),
        )

        if (deleted > 0) logger.info({ deleted }, OUTBOX_LOGS.EXPIRY_SWEEP_DELETED)
      },
    })
  }

  async purgeOldEvents(): Promise<void> {
    await withDistributedLock({
      lockKey: OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_RETENTION,
      ttlMs: this.LOCK_TTL_MS,
      work: async (renew) => {
        const cutoff = new Date(Date.now() - ms(`${OUTBOX_CONSTANTS.RETENTION.DAYS}d`))
        const byStatus: StatusCount = {}
        const deleted = await deleteInBatches('retention_purge', renew, async (size) => {
          const batch = await this.outboxRepository.deleteOlderThan(cutoff, size)
          if (isErr(batch)) return batch
          addStatusCount(byStatus, batch.value.byStatus)
          return ok(batch.value.deleted)
        })

        if (deleted > 0) reportPurge(deleted, byStatus)
      },
    })
  }

  async purgeFailedEvents(customCutoff?: Date): Promise<void> {
    await withDistributedLock({
      lockKey: OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_FAILED_PURGE,
      ttlMs: this.LOCK_TTL_MS,
      work: async (renew) => {
        const cutoff = customCutoff ?? new Date(Date.now() - ms(`${OUTBOX_CONSTANTS.RETENTION.FAILED_DAYS}d`))
        const deleted = await deleteInBatches('failed_purge', renew, (size) =>
          this.outboxRepository.deleteFailedOlderThan(cutoff, size),
        )

        if (deleted > 0) logger.info({ deleted }, OUTBOX_LOGS.FAILED_PURGED)
      },
    })
  }
}

/**
 * Um lote por iteração, renovando o lock entre lotes, até um lote incompleto
 * dizer que a tabela esvaziou. Uma falha sobe para o worker, que repete e
 * alerta; o que já foi apagado fica na métrica.
 */
async function deleteInBatches(
  operation: string,
  renew: () => Promise<void>,
  deleteBatch: (size: number) => Promise<Result<number, AppError>>,
): Promise<number> {
  const size = OUTBOX_CONSTANTS.RETENTION.BATCH_SIZE
  let total = 0
  let lastBatch: number = size

  while (lastBatch === size) {
    await renew()

    const result = await deleteBatch(size)
    if (isErr(result)) throw result.error

    lastBatch = result.value
    total += lastBatch
    if (lastBatch > 0) collectMetricsOutboxMaintenanceDeleted?.inc({ operation }, lastBatch)
  }

  return total
}

function addStatusCount(total: StatusCount, batch: StatusCount): void {
  for (const [status, count] of Object.entries(batch) as [IOutboxEventStatus, number][]) {
    total[status] = (total[status] ?? 0) + count
  }
}

/**
 * PENDING/SENDING com 14+ dias é lixo inalcançável (o cap de attempts teria
 * transicionado para FAILED) — mas merece investigação, então sobe a warn.
 */
function reportPurge(totalDeleted: number, totalByStatus: StatusCount): void {
  const nonTerminal =
    (totalByStatus[IOutboxEventStatus.PENDING] ?? 0) + (totalByStatus[IOutboxEventStatus.SENDING] ?? 0)

  if (nonTerminal > 0) {
    logger.warn({ deleted: totalDeleted, byStatus: totalByStatus }, OUTBOX_LOGS.RETENTION_PURGED_NON_TERMINAL)
    return
  }

  logger.info({ deleted: totalDeleted, byStatus: totalByStatus }, OUTBOX_LOGS.RETENTION_PURGED)
}
