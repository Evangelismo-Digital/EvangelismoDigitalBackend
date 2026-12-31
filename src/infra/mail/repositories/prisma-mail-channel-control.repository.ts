import { prisma } from '@infra/database/prisma'
import { err, ok, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import type { MailChannel } from '@infra/mail/interfaces/mail-sender.interface'
import type { IMailChannelControlRepository, MailChannelState } from './mail-channel-control-repository.interface'

function mapPrismaChannelState(
  channel: MailChannel,
  row: { pausedUntil: Date | null; pauseReason: string | null; consecutiveFailures: number } | null,
  now: Date,
): MailChannelState {
  if (!row) {
    return { channel, paused: false, pausedUntil: null, pauseReason: null, consecutiveFailures: 0 }
  }
  const paused = row.pausedUntil !== null && row.pausedUntil.getTime() > now.getTime()
  return {
    channel,
    paused,
    pausedUntil: paused ? row.pausedUntil : null,
    pauseReason: paused ? row.pauseReason : null,
    consecutiveFailures: row.consecutiveFailures,
  }
}

export class PrismaMailChannelControlRepository implements IMailChannelControlRepository {
  async getChannelState(channel: MailChannel, now = new Date()): Promise<Result<MailChannelState, AppError>> {
    try {
      const row = await prisma.mailChannelControl.findUnique({ where: { channel } })
      return ok(mapPrismaChannelState(channel, row, now))
    } catch (error) {
      return err(new DatabaseQueryError(error))
    }
  }

  async pauseChannel(channel: MailChannel, pausedUntil: Date, reason: string): Promise<Result<void, AppError>> {
    try {
      await prisma.mailChannelControl.upsert({
        where: { channel },
        create: { channel, pausedUntil, pauseReason: reason, consecutiveFailures: 1 },
        update: {
          pausedUntil,
          pauseReason: reason,
          consecutiveFailures: { increment: 1 },
        },
      })
      return ok(undefined)
    } catch (error) {
      return err(new DatabaseQueryError(error))
    }
  }

  async recordSuccess(channel: MailChannel): Promise<Result<void, AppError>> {
    try {
      await prisma.mailChannelControl.upsert({
        where: { channel },
        create: { channel, pausedUntil: null, pauseReason: null, consecutiveFailures: 0 },
        update: { pausedUntil: null, pauseReason: null, consecutiveFailures: 0 },
      })
      return ok(undefined)
    } catch (error) {
      return err(new DatabaseQueryError(error))
    }
  }
}
