import { Counter, Histogram } from 'prom-client'
import { getRegistry } from './index'

const registry = getRegistry()

export const collectMetricsEmailsSent = registry
  ? new Counter({
      name: 'emails_sent_total',
      help: 'Emails successfully sent to SMTP, counted per successful send (per recipient; a degraded-path re-send re-increments)',
      registers: [registry],
    })
  : null

export const collectMetricsEmailsFailed = registry
  ? new Counter({
      name: 'emails_failed_total',
      help: 'Email send failures per attempt: the provider answered with an error (provider) or not at all (no_answer)',
      labelNames: ['error_type'],
      registers: [registry],
    })
  : null
for (const error_type of ['provider', 'no_answer']) collectMetricsEmailsFailed?.inc({ error_type }, 0)

export const collectMetricsEmailsSkipped = registry
  ? new Counter({
      name: 'emails_skipped_total',
      help: 'Email jobs not sent for a non-failure reason (already_sent, processing, stale, suppressed or channel_paused)',
      labelNames: ['reason'],
      registers: [registry],
    })
  : null

export const collectMetricsEmailBatchDuration = registry
  ? new Histogram({
      name: 'email_batch_duration_seconds',
      help: 'Duration of one send attempt, until the provider answered or not',
      buckets: [0.5, 1, 2, 5, 10, 30, 60],
      registers: [registry],
    })
  : null

export const collectMetricsEmailsPermanentRejections = registry
  ? new Counter({
      name: 'emails_permanent_rejections_total',
      help: 'E-mails a provider will never accept (invalid address or content), not tried again',
      registers: [registry],
    })
  : null
