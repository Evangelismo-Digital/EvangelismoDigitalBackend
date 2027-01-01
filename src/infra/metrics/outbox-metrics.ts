import { Counter, Gauge, Histogram } from 'prom-client'
import { getRegistry } from './index'
import { TERMINAL_ERROR_CODES } from '@infra/outbox/policies/outbox-retry-policy'

const registry = getRegistry()

export const collectMetricsOutboxEventsDispatched = registry
  ? new Counter({
      name: 'outbox_events_dispatched_total',
      help: 'Events successfully enqueued to BullMQ',
      registers: [registry],
    })
  : null

export const collectMetricsOutboxEventsClaimed = registry
  ? new Counter({
      name: 'outbox_events_claimed_total',
      help: 'Outbox CAS claim attempts by outcome (claimed | contention)',
      labelNames: ['outcome'],
      registers: [registry],
    })
  : null

export const collectMetricsOutboxEventsReverted = registry
  ? new Counter({
      name: 'outbox_events_reverted_total',
      help: 'Dispatch failed and the event was successfully reverted to PENDING',
      registers: [registry],
    })
  : null

export const collectMetricsOutboxEventsRevertFailed = registry
  ? new Counter({
      name: 'outbox_events_revert_failed_total',
      help: 'Dispatch failed and the revert-to-PENDING write also failed (stranded in SENDING)',
      registers: [registry],
    })
  : null

export const collectMetricsOutboxEventsMarkedAsTerminalFail = registry
  ? new Counter({
      name: 'outbox_events_marked_as_terminal_fail_total',
      help: 'Events that became FAILED, by reason (provider refused, invalid payload, every cycle failed)',
      labelNames: ['reason'],
      registers: [registry],
    })
  : null
// Born at 0: increase() cannot see a series whose first value is already 1.
for (const reason of TERMINAL_ERROR_CODES) collectMetricsOutboxEventsMarkedAsTerminalFail?.inc({ reason }, 0)

export const collectMetricsOutboxEventsExpired = registry
  ? new Counter({
      name: 'outbox_events_expired_total',
      help: 'Password resets that expired before they could be sent (too_late | channel_paused)',
      labelNames: ['reason'],
      registers: [registry],
    })
  : null
for (const reason of ['too_late', 'channel_paused']) collectMetricsOutboxEventsExpired?.inc({ reason }, 0)

export const collectMetricsOutboxEventsStuckSendingEventsRecovered = registry
  ? new Counter({
      name: 'outbox_events_stuck_sending_events_recovered_total',
      help: 'Stuck SENDING events reprocessed by the recovery loop',
      registers: [registry],
    })
  : null

export const collectMetricsOutboxCronRuns = registry
  ? new Counter({
      name: 'outbox_cron_runs_total',
      help: 'Outbox cron executions by phase',
      labelNames: ['phase'],
      registers: [registry],
    })
  : null

export const collectMetricsOutboxCronFailures = registry
  ? new Counter({
      name: 'outbox_cron_failures_total',
      help: 'Maintenance phase failures by phase and outcome (retrying | exhausted)',
      labelNames: ['phase', 'outcome'],
      registers: [registry],
    })
  : null

export const collectMetricsMaintenanceLastSuccess = registry
  ? new Gauge({
      name: 'maintenance_phase_last_success_timestamp_seconds',
      help: 'When each maintenance phase last finished without error',
      labelNames: ['phase'],
      registers: [registry],
    })
  : null

export const collectMetricsOutboxMaintenanceDeleted = registry
  ? new Counter({
      name: 'outbox_maintenance_deleted_total',
      help: 'Events deleted by maintenance sweeps, by operation',
      labelNames: ['operation'],
      registers: [registry],
    })
  : null

export const collectMetricsOutboxCleanupBatches = registry
  ? new Counter({
      name: 'outbox_cleanup_batches_total',
      help: 'Incremental cleanup batches executed by operation',
      labelNames: ['operation'],
      registers: [registry],
    })
  : null

export const collectMetricsOutboxCleanupContinuations = registry
  ? new Counter({
      name: 'outbox_cleanup_continuations_total',
      help: 'Incremental cleanup continuation jobs scheduled by operation',
      labelNames: ['operation'],
      registers: [registry],
    })
  : null

export const collectMetricsOutboxOldestPendingAge = registry
  ? new Gauge({
      name: 'outbox_oldest_pending_age_seconds',
      help: 'Age in seconds since the oldest valid PENDING outbox event occurred',
      registers: [registry],
    })
  : null

export const collectMetricsOutboxOldestDueAge = registry
  ? new Gauge({
      name: 'outbox_oldest_due_age_seconds',
      help: 'Age in seconds since the oldest due PENDING outbox event became eligible',
      registers: [registry],
    })
  : null

export const collectMetricsOutboxStuckSendingGauge = registry
  ? new Gauge({
      name: 'outbox_stuck_sending_events',
      help: 'Count of valid SENDING outbox events at or beyond the stuck threshold',
      registers: [registry],
    })
  : null

export const collectMetricsOutboxRecoveryDelay = registry
  ? new Histogram({
      name: 'outbox_recovery_delay_seconds',
      help: 'Seconds from recovery eligibility until confirmed republish by class (pending | stuck)',
      labelNames: ['class'],
      buckets: [5, 15, 30, 60, 120, 300, 600, 1_500, 3_600],
      registers: [registry],
    })
  : null

export const collectMetricsOutboxRecoveryCycleDuration = registry
  ? new Histogram({
      name: 'outbox_recovery_cycle_duration_seconds',
      help: 'Duration of each outbox recovery cycle in seconds',
      buckets: [0.1, 0.5, 1, 2, 5, 10, 20, 30],
      registers: [registry],
    })
  : null

export const collectMetricsOutboxRecoveryEvents = registry
  ? new Counter({
      name: 'outbox_recovery_events_total',
      help: 'Outbox recovery outcomes by class and outcome',
      labelNames: ['class', 'outcome'],
      registers: [registry],
    })
  : null

export const collectMetricsOutboxRecoveryLastSuccess = registry
  ? new Gauge({
      name: 'outbox_recovery_last_success_timestamp_seconds',
      help: 'Timestamp of the last healthy outbox recovery cycle',
      registers: [registry],
    })
  : null

export const collectMetricsMailChannelPaused = registry
  ? new Gauge({
      name: 'mail_channel_paused',
      help: 'Whether a mail delivery channel is paused, by reason (1 = paused, 0 = active)',
      labelNames: ['channel', 'reason'],
      registers: [registry],
    })
  : null

export const collectMetricsOutboxSignalPublished = registry
  ? new Counter({
      name: 'outbox_signal_published_total',
      help: 'Pub/Sub wakeup signals published after an outbox write (deprecated in favor of outbox_dispatch_enqueued_total)',
      registers: [registry],
    })
  : null

export const collectMetricsOutboxSignalPublishFailed = registry
  ? new Counter({
      name: 'outbox_signal_publish_failed_total',
      help: 'Pub/Sub signal publish failures (deprecated in favor of outbox_dispatch_enqueue_failed_total)',
      registers: [registry],
    })
  : null

export const collectMetricsOutboxDispatchEnqueued = registry
  ? new Counter({
      name: 'outbox_dispatch_enqueued_total',
      help: 'Events successfully enqueued to outbox-dispatch queue',
      registers: [registry],
    })
  : null

export const collectMetricsOutboxDispatchEnqueueFailed = registry
  ? new Counter({
      name: 'outbox_dispatch_enqueue_failed_total',
      help: 'Failures enqueuing event to outbox-dispatch queue (Redis down)',
      registers: [registry],
    })
  : null
