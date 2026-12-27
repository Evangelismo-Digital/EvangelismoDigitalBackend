import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

// Habilita métricas: o registry lê env de '@config/env/index'.
vi.mock('@config/env/index', () => ({
  env: {
    METRICS_ENABLED: true,
  },
}))

import type { Counter, Metric, Registry } from 'prom-client'

// Loaded afresh inside each test, never at file level: prom-client throws at
// construction on a blank name, help or label, and a throw while collecting the
// file is reported as "no test failed" rather than as a failure. A fresh module
// graph per test also gives every test its own registry.
type MarketingMetrics = typeof import('./marketing-metrics')
type MetricKey = keyof MarketingMetrics

let loaded: Promise<{ metrics: MarketingMetrics; registry: Registry | null }> | undefined

function load() {
  loaded ??= (async () => {
    const { getRegistry } = await import('./index.js')
    const metrics = await import('./marketing-metrics.js')
    return { metrics, registry: getRegistry() }
  })()
  return loaded
}

async function metric(key: MetricKey): Promise<Metric> {
  const found = (await load()).metrics[key]
  if (!found) throw new Error('metric should exist while METRICS_ENABLED=true')
  return found as Metric
}

async function counter(key: MetricKey): Promise<Counter<string>> {
  return (await metric(key)) as Counter<string>
}

interface MetricSnapshot {
  name: string
  help: string
  type: string
  values: Array<{ value: number; labels: Record<string, string | number> }>
}

async function snapshot(key: MetricKey): Promise<MetricSnapshot> {
  return ((await metric(key)) as unknown as { get: () => Promise<MetricSnapshot> }).get()
}

async function registered(name: string): Promise<MetricSnapshot | undefined> {
  const { registry } = await load()
  if (!registry) throw new Error('registry should exist while METRICS_ENABLED=true')
  const all = (await registry.getMetricsAsJSON()) as unknown as MetricSnapshot[]
  return all.find((m) => m.name === name)
}

describe('marketing metrics (enabled)', () => {
  beforeEach(() => {
    vi.resetModules()
    loaded = undefined
  })

  it.each<[string, string, MetricKey]>([
    [
      'marketing_signup_outcomes_total',
      'Marketing signups finished, by outcome and safe reason code',
      'collectMetricsMarketingSignupOutcome',
    ],
    [
      'marketing_signup_retries_total',
      'Marketing signup tries put back to wait, by safe reason code',
      'collectMetricsMarketingSignupRetry',
    ],
    [
      'marketing_signup_enqueue_total',
      'Rings to the marketing-signup queue, by result',
      'collectMetricsMarketingSignupEnqueue',
    ],
    [
      'marketing_queue_pauses_total',
      'Automatic pauses of the marketing signup queue, by safe reason code',
      'collectMetricsMarketingQueuePause',
    ],
  ])('registers %s with its help text on the shared registry', async (name, help, key) => {
    const own = await snapshot(key)
    const inRegistry = await registered(name)

    expect(own.name).toBe(name)
    expect(own.help).toBe(help)
    expect(inRegistry?.help).toBe(help)
  })

  it('counts outcomes as a counter labelled by outcome and reason', async () => {
    const outcomes = await counter('collectMetricsMarketingSignupOutcome')
    outcomes.inc({ outcome: 'dead', reason: 'validation_rejected' })
    outcomes.inc({ outcome: 'dead', reason: 'validation_rejected' })

    const data = await snapshot('collectMetricsMarketingSignupOutcome')

    expect(data.type).toBe('counter')
    expect(data.values).toEqual([{ value: 2, labels: { outcome: 'dead', reason: 'validation_rejected' } }])
  })

  it.each<[string, MetricKey, string, string]>([
    ['retries', 'collectMetricsMarketingSignupRetry', 'reason', 'timeout'],
    ['enqueue', 'collectMetricsMarketingSignupEnqueue', 'result', 'enqueued'],
    ['pauses', 'collectMetricsMarketingQueuePause', 'reason', 'throttled'],
  ])('counts %s as a counter with the single label', async (_title, key, label, value) => {
    ;(await counter(key)).inc({ [label]: value })

    const data = await snapshot(key)

    expect(data.type).toBe('counter')
    expect(data.values).toEqual([{ value: 1, labels: { [label]: value } }])
  })

  it.each<[string, MetricKey, Record<string, string>]>([
    ['outcomes', 'collectMetricsMarketingSignupOutcome', { outcome: 'dead', reason: 'x', extra: 'y' }],
    ['retries', 'collectMetricsMarketingSignupRetry', { reason: 'x', extra: 'y' }],
    ['enqueue', 'collectMetricsMarketingSignupEnqueue', { result: 'x', extra: 'y' }],
    ['pauses', 'collectMetricsMarketingQueuePause', { reason: 'x', extra: 'y' }],
  ])('rejects a label outside the closed set on %s, keeping the series count fixed', async (_title, key, labels) => {
    const target = await counter(key)

    expect(() => target.inc(labels)).toThrow(/extra/)
  })

  describe('the state of the queue, read when Prometheus asks', () => {
    const GAUGES = [
      ['marketing_signup_overdue_seconds', 'Longest wait of a due marketing signup while the queue is open'],
      ['marketing_queue_paused_by_hand_seconds', 'How long the marketing queue has been paused by hand'],
      [
        'constant_contact_token_age_seconds',
        'Time since the Constant Contact tokens were last renewed (0 when sync is off)',
      ],
      ['marketing_queue_blocked', '1 while the marketing queue waits for an operator, by safe reason code'],
    ] as const

    async function scrape(): Promise<Record<string, MetricSnapshot['values']>> {
      const { registry } = await load()
      const all = (await registry?.getMetricsAsJSON()) as unknown as MetricSnapshot[]
      return Object.fromEntries(
        GAUGES.map(([name]) => [name, all.find((candidate) => candidate.name === name)?.values ?? []]),
      )
    }

    const HEALTHY = { overdueSeconds: 0, pausedByHandSeconds: 0, blockedReason: null, tokenAgeSeconds: 0 }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T12:00:00Z') })
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('shows every value in the same scrape, from a single read', async () => {
      const read = vi.fn(async () => ({
        overdueSeconds: 90,
        pausedByHandSeconds: 60,
        blockedReason: 'invalid_grant',
        tokenAgeSeconds: 30,
      }))
      ;(await load()).metrics.publishMarketingQueueState(read)

      expect(await scrape()).toEqual({
        marketing_signup_overdue_seconds: [{ value: 90, labels: {} }],
        marketing_queue_paused_by_hand_seconds: [{ value: 60, labels: {} }],
        constant_contact_token_age_seconds: [{ value: 30, labels: {} }],
        marketing_queue_blocked: [{ value: 1, labels: { reason: 'invalid_grant' } }],
      })
      expect(read).toHaveBeenCalledTimes(1)
      for (const [name, help] of GAUGES) {
        expect(await registered(name)).toMatchObject({ help, type: 'gauge' })
      }
    })

    it('asks the database once in 5 minutes, however often Prometheus collects', async () => {
      const read = vi.fn(async () => HEALTHY)
      ;(await load()).metrics.publishMarketingQueueState(read)

      for (let second = 0; second < 300; second += 30) {
        await scrape()
        vi.advanceTimersByTime(30_000)
      }
      expect(read).toHaveBeenCalledTimes(1)

      await scrape()
      expect(read).toHaveBeenCalledTimes(2)
    })

    it.each([
      ['does not answer', async () => null],
      ['fails', async () => Promise.reject(new Error('connection lost'))],
    ])('asks again on the very next collection when the database %s', async (_title, broken) => {
      const read = vi
        .fn<() => Promise<typeof HEALTHY | null>>()
        .mockImplementationOnce(broken)
        .mockResolvedValue({
          ...HEALTHY,
          overdueSeconds: 90,
        })
      ;(await load()).metrics.publishMarketingQueueState(read)

      await scrape().catch(() => undefined)

      expect((await scrape()).marketing_signup_overdue_seconds).toEqual([{ value: 90, labels: {} }])
    })

    it('follows the state on the next read, dropping a reason that no longer blocks', async () => {
      const state = { overdueSeconds: 90, pausedByHandSeconds: 0, tokenAgeSeconds: 0 }
      const read = vi
        .fn<() => Promise<typeof state & { blockedReason: string | null }>>()
        .mockResolvedValueOnce({ ...state, blockedReason: 'invalid_grant' })
        .mockResolvedValueOnce({ ...state, overdueSeconds: 0, blockedReason: null })
      ;(await load()).metrics.publishMarketingQueueState(read)

      await scrape()
      vi.advanceTimersByTime(300_000)
      const next = await scrape()

      expect(next.marketing_signup_overdue_seconds).toEqual([{ value: 0, labels: {} }])
      expect(next.marketing_queue_blocked).toEqual([])
    })

    it('keeps the last known values when the database does not answer', async () => {
      const state = { overdueSeconds: 90, pausedByHandSeconds: 0, blockedReason: 'invalid_grant', tokenAgeSeconds: 0 }
      const read = vi.fn<() => Promise<typeof state | null>>().mockResolvedValueOnce(state).mockResolvedValueOnce(null)
      ;(await load()).metrics.publishMarketingQueueState(read)

      const before = await scrape()
      vi.advanceTimersByTime(300_000)

      expect(await scrape()).toEqual(before)
    })
  })
})

describe('marketing metrics (disabled)', () => {
  it('exports null for every metric, and never reads the queue, when METRICS_ENABLED=false', async () => {
    vi.resetModules()
    vi.doMock('@config/env/index', () => ({ env: { METRICS_ENABLED: false } }))

    const disabled = await import('./marketing-metrics.js')
    const read = vi.fn()
    disabled.publishMarketingQueueState(read)

    expect(disabled.collectMetricsMarketingSignupOutcome).toBeNull()
    expect(disabled.collectMetricsMarketingSignupRetry).toBeNull()
    expect(disabled.collectMetricsMarketingSignupEnqueue).toBeNull()
    expect(disabled.collectMetricsMarketingQueuePause).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })
})
