import { prisma } from '@infra/database/prisma'
import { err, isErr, ok, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import type { MailChannel } from '@infra/mail/interfaces/mail-sender.interface'
import {
  type IMailChannelControlRepository,
  type MailChannelAdmission,
  type MailChannelState,
  type MailPauseReason,
  PROBE_INTERVAL_MS,
  toChannelState,
} from './mail-channel-control-repository.interface'

export class PrismaMailChannelControlRepository implements IMailChannelControlRepository {
  async getChannelState(channel: MailChannel, now = new Date()): Promise<Result<MailChannelState, AppError>> {
    return this.run(async () => toChannelState(await prisma.mailChannelControl.findUnique({ where: { channel } }), now))
  }

  async admit(channel: MailChannel, now = new Date()): Promise<Result<MailChannelAdmission, AppError>> {
    const found = await this.getChannelState(channel, now)
    if (isErr(found)) return found

    const state = found.value
    if (state.status === 'open') return ok({ kind: 'open' })
    if (!state.probeDue) return ok({ kind: 'closed', until: state.until, reason: state.reason })
    return this.takeProbe(channel, state.until, now)
  }

  async pauseChannel(channel: MailChannel, until: Date, reason: MailPauseReason): Promise<Result<void, AppError>> {
    return this.run(async () => {
      const created = await prisma.mailChannelControl.createMany({
        data: { channel, pausedUntil: until, pauseReason: reason, consecutiveFailures: 1 },
        skipDuplicates: true,
      })
      if (created.count === 1) return

      await prisma.mailChannelControl.updateMany({
        where: { channel, OR: [{ pausedUntil: null }, { pausedUntil: { lt: until } }] },
        data: { pausedUntil: until, pauseReason: reason, consecutiveFailures: { increment: 1 } },
      })
    })
  }

  async reopenAfterProbe(channel: MailChannel): Promise<Result<void, AppError>> {
    return this.run(async () => {
      await prisma.mailChannelControl.updateMany({
        where: { channel, pauseReason: 'CREDENTIALS_REFUSED' },
        data: { pausedUntil: null, pauseReason: null, consecutiveFailures: 0 },
      })
    })
  }

  /** The conditional UPDATE picks a single winner among all workers, and starts the next wait. */
  private takeProbe(channel: MailChannel, until: Date, now: Date): Promise<Result<MailChannelAdmission, AppError>> {
    const nextProbeAt = new Date(now.getTime() + PROBE_INTERVAL_MS)

    return this.run(async () => {
      const { count } = await prisma.mailChannelControl.updateMany({
        where: { channel, pauseReason: 'CREDENTIALS_REFUSED', pausedUntil: until },
        data: { pausedUntil: nextProbeAt },
      })
      return count === 1 ? { kind: 'probe' } : { kind: 'closed', until: nextProbeAt, reason: 'CREDENTIALS_REFUSED' }
    })
  }

  private async run<T>(query: () => Promise<T>): Promise<Result<T, AppError>> {
    try {
      return ok(await query())
    } catch (error) {
      return err(new DatabaseQueryError(error))
    }
  }
}
