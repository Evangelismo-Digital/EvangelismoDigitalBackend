import { isErr } from '@common/utils/result'
import { logger } from '@infra/logger'
import { makeSendEmailUseCase } from '@infra/mail/factories/make-send-email.service'
import type { IMailJobData } from '@infra/mail/interfaces/mail-job-data.interface'
import {
  type IEmailSuppressionRepository,
  isComplaint,
} from '@infra/mail/repositories/email-suppression-repository.interface'
import type { IMailChannelControlRepository } from '@infra/mail/repositories/mail-channel-control-repository.interface'
import {
  collectMetricsEmailBatchDuration,
  collectMetricsEmailsFailed,
  collectMetricsEmailsSent,
  collectMetricsEmailsSkipped,
} from '@infra/metrics/email-metrics'
import type { SendGuard } from './send-guard'
import { findProviderAnswer, readSendFailure, type SendOutcome } from './send-outcome'

interface SendDeps {
  readonly channelControl: IMailChannelControlRepository
  readonly suppressions: IEmailSuppressionRepository
}

/** Throws only before anything was sent, when the database or Redis does not answer. */
export async function attemptSend(
  { email }: { readonly email: IMailJobData },
  { channelControl, suppressions }: SendDeps,
  guard: SendGuard,
): Promise<SendOutcome> {
  if (await isSuppressed(email, suppressions)) return { kind: 'suppressed' }

  const idempotencyKey = await guard.idempotencyKey()
  const admission = await channelControl.admit(email.channel)
  if (isErr(admission)) throw admission.error
  if (admission.value.kind === 'closed') {
    collectMetricsEmailsSkipped?.inc({ reason: 'channel_paused' })
    return { ...admission.value, kind: 'paused' }
  }

  const outcome = await send(email, idempotencyKey, guard)
  await updateChannel(email, outcome, admission.value.kind === 'probe', channelControl)
  return outcome
}

/** The staff list is ours: only addresses reached through Brevo can be suppressed. */
async function isSuppressed(email: IMailJobData, suppressions: IEmailSuppressionRepository): Promise<boolean> {
  if (email.channel !== 'brevo') return false

  const found = await suppressions.findReason(email.to)
  if (isErr(found)) throw found.error
  if (!found.value) return false
  return !(email.requestedByRecipient && isComplaint(found.value))
}

async function send(email: IMailJobData, idempotencyKey: string, guard: SendGuard): Promise<SendOutcome> {
  const { to, replyTo, subject, message, html, channel } = email
  const stopTimer = collectMetricsEmailBatchDuration?.startTimer()
  const result = await makeSendEmailUseCase().execute({ to, replyTo, subject, message, html, channel, idempotencyKey })
  stopTimer?.()

  if (!isErr(result)) {
    collectMetricsEmailsSent?.inc()
    return { kind: 'sent' }
  }

  const outcome = readSendFailure(result.error)
  // "Already processed": an earlier try of this e-mail did go out.
  if (outcome.kind !== 'sent') await recordFailure(result.error, guard)
  return outcome
}

async function recordFailure(error: unknown, guard: SendGuard): Promise<void> {
  const answered = findProviderAnswer(error) !== null
  collectMetricsEmailsFailed?.inc({ error_type: answered ? 'provider' : 'no_answer' })
  if (answered) await guard.refused()
}

async function updateChannel(
  { channel }: IMailJobData,
  outcome: SendOutcome,
  isProbe: boolean,
  channelControl: IMailChannelControlRepository,
): Promise<void> {
  if (outcome.kind === 'paused') {
    const paused = await channelControl.pauseChannel(channel, outcome.until, outcome.reason)
    if (isErr(paused)) throw paused.error
    logger.error({ channel, reason: outcome.reason, until: outcome.until }, 'Canal de e-mail pausado')
    return
  }
  if (!isProbe || outcome.kind === 'retry') return

  // Accepted, or refused only for what this e-mail says: either way the credentials work.
  const reopened = await channelControl.reopenAfterProbe(channel)
  // Already sent, so it cannot fail the job: the next probe reopens the channel.
  if (isErr(reopened)) logger.error({ channel, err: reopened.error }, 'Falha ao reabrir o canal de e-mail')
}
