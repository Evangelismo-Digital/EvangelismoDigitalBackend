import { getRegistry } from '@infra/metrics'

/** What Prometheus would read for this series right now; 0 when it does not exist. */
export async function metricValue(name: string, labels: Record<string, string> = {}): Promise<number> {
  const metric = await getRegistry()?.getSingleMetric(name)?.get()
  const matches = metric?.values.filter((series) =>
    Object.entries(labels).every(([label, value]) => (series.labels as Record<string, unknown>)[label] === value),
  )
  return matches?.[0]?.value ?? 0
}
