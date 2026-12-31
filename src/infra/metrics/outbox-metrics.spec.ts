import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@config/env/index', () => ({ env: { METRICS_ENABLED: true } }))

/** Loaded afresh in each test: the metrics are created when the module loads. */
async function load() {
  vi.resetModules()
  const { getRegistry } = await import('./index.js')
  return { getRegistry, module: await import('./outbox-metrics.js') }
}

async function published() {
  const { getRegistry } = await load()
  const metrics = (await getRegistry()?.getMetricsAsJSON()) ?? []
  // The registry also holds the default metrics of the Node process.
  const ours = metrics.filter(({ name }) => /^(outbox|maintenance)_/.test(name))
  return new Map(ours.map(({ name, type, help }) => [name, { type, help }]))
}

describe('outbox metrics', () => {
  it('publishes the names the alerts and dashboards were built on', async () => {
    const names = [...(await published()).entries()].map(([name, { type }]) => `${type} ${name}`)

    expect(names.sort()).toEqual([
      'counter outbox_cleanup_batches_total',
      'counter outbox_cleanup_continuations_total',
      'counter outbox_cron_failures_total',
      'counter outbox_cron_runs_total',
      'counter outbox_dispatch_enqueue_failed_total',
      'counter outbox_dispatch_enqueued_total',
      'counter outbox_events_claimed_total',
      'counter outbox_events_dispatched_total',
      'counter outbox_events_expired_total',
      'counter outbox_events_marked_as_terminal_fail_total',
      'counter outbox_events_revert_failed_total',
      'counter outbox_events_reverted_total',
      'counter outbox_events_stuck_sending_events_recovered_total',
      'counter outbox_maintenance_deleted_total',
      'counter outbox_recovery_events_total',
      'counter outbox_signal_publish_failed_total',
      'counter outbox_signal_published_total',
      'gauge maintenance_phase_last_success_timestamp_seconds',
      'gauge outbox_oldest_due_age_seconds',
      'gauge outbox_oldest_pending_age_seconds',
      'gauge outbox_recovery_last_success_timestamp_seconds',
      'gauge outbox_stuck_sending_events',
      'histogram outbox_recovery_cycle_duration_seconds',
      'histogram outbox_recovery_delay_seconds',
    ])
  })

  it('has every outbox and maintenance metric an alert reads: an alert on a missing one never fires', async () => {
    const alerts = readFileSync('prometheus/alerts.yml', 'utf8')
    const read = new Set(alerts.match(/\b(?:outbox_\w+_total|maintenance_phase_\w+)\b/g))
    const names = await published()

    expect(read.size).toBeGreaterThan(4)
    expect([...read].filter((name) => !names.has(name))).toEqual([])
  })

  it('explains each metric to whoever reads the dashboard', async () => {
    const unexplained = [...(await published()).entries()].filter(([, { help }]) => help.length < 20)

    expect(unexplained).toEqual([])
  })

  it.each([
    ['collectMetricsOutboxEventsClaimed', ['outcome']],
    ['collectMetricsOutboxCronRuns', ['phase']],
    ['collectMetricsOutboxCronFailures', ['phase', 'outcome']],
    ['collectMetricsMaintenanceLastSuccess', ['phase']],
    ['collectMetricsOutboxMaintenanceDeleted', ['operation']],
  ] as const)('%s accepts exactly its labels', async (metric, labels) => {
    const { module } = await load()
    const values = Object.fromEntries(labels.map((label) => [label, 'x']))
    const record = (given: Record<string, string>) => {
      module[metric]?.inc(given as never)
    }

    expect(() => {
      record(values)
    }).not.toThrow()
    expect(() => {
      record({ ...values, unknown: 'x' })
    }).toThrow('unknown')
  })
})
