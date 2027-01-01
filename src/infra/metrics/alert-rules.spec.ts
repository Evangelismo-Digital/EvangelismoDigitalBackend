/**
 * An alert on a metric that does not exist, or on a label value nobody writes, never fires and
 * nothing says so: `emails_failed_total{error_type="smtp"}` was such an alert. Here every rule is
 * checked against the registry of the application itself.
 */
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@config/env/index', () => ({ env: { METRICS_ENABLED: true } }))

/** Published by the exporters, `fastify-metrics` or prom-client's defaults, not by our modules. */
const FROM_OTHERS = /^(up|vector|pg_|redis_|node_|nodejs_|http_request_duration_seconds)/
const FUNCTIONS =
  /^(sum|max|min|by|on|and|or|unless|offset|rate|increase|time|absent|clamp_min|histogram_quantile|ignoring|group_left|job|le)$/

interface Selector {
  readonly alert: string
  readonly metric: string
  readonly labels: [string, string][]
}

function readSelectors(): Selector[] {
  const rules = readFileSync('prometheus/alerts.yml', 'utf8')
    .split(/^\s*- alert: /m)
    .slice(1)
  return rules.flatMap((rule) => {
    const alert = rule.slice(0, rule.indexOf('\n')).trim()
    const expr = /expr:([\s\S]*?)\n\s+(?:#|for:|labels:)/.exec(rule)?.[1] ?? ''
    const withoutGrouping = expr.replaceAll(/\b(by|on|ignoring|without)\s*\([^)]*\)/g, ' ')
    return [...withoutGrouping.matchAll(/\b([a-z][a-z0-9_]*)\b\s*(?:\{([^}]*)\})?(?!\s*\()/g)]
      .filter(([, name]) => name.includes('_') && !FUNCTIONS.test(name))
      .map(([, metric, matchers = '']) => ({
        alert,
        metric,
        labels: [...matchers.matchAll(/(\w+)="([^"]*)"/g)].map(([, label, value]): [string, string] => [label, value]),
      }))
  })
}

const selectors = readSelectors().filter(({ metric }) => !FROM_OTHERS.test(metric))
const series = new Map<string, Record<string, unknown>[]>()

beforeAll(async () => {
  const { getRegistry } = await import('./index.js')
  await import('./outbox-metrics.js')
  await import('./email-metrics.js')
  await import('./analytics-metrics.js')
  await import('./bullmq-metrics.js')
  await import('./cache-metrics.js')
  await import('./lock-metrics.js')
  const { publishMarketingQueueState } = await import('./marketing-metrics.js')
  // Created only when the worker starts publishing them.
  publishMarketingQueueState(async () => null)
  await import('./provider-metrics.js')
  await import('./rate-limiter-metrics.js')
  for (const metric of (await getRegistry()?.getMetricsAsJSON()) ?? []) {
    series.set(
      metric.name,
      (metric.values as { labels: Record<string, unknown> }[]).map(({ labels }) => labels),
    )
  }
})

describe('the alert rules', () => {
  it('are read from the file: this spec would pass on an empty list', () => {
    expect(selectors.length).toBeGreaterThan(30)
    expect(new Set(selectors.map(({ alert }) => alert))).toContain('PasswordResetLost')
  })

  it('watch only metrics the application publishes', () => {
    const unknown = selectors.filter(({ metric }) => !series.has(metric.replace(/_(bucket|count|sum)$/, '')))

    expect(unknown.map(({ alert, metric }) => `${alert}: ${metric}`)).toEqual([])
  })

  it('on the e-mail metrics, watch only label values that are there since the start', () => {
    const watched = selectors.filter(({ metric }) => metric === 'emails_failed_total')
    const missing = watched.flatMap(({ metric, labels }) =>
      labels.filter(([label, value]) => !series.get(metric)?.some((labelsOf) => labelsOf[label] === value)),
    )

    expect(watched.length).toBeGreaterThan(0)
    expect(missing).toEqual([])
  })
})
