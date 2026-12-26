import { Counter, Gauge } from 'prom-client'
import { getRegistry } from './index'

/**
 * Delivery of marketing signups to Constant Contact. Every label is a closed set
 * (outcome, reason code) — never an id, address or provider message — so the
 * series count stays fixed however many people subscribe.
 */
const registry = getRegistry()

/** How each signup ended: succeeded | superseded | dead. */
export const collectMetricsMarketingSignupOutcome = registry
  ? new Counter({
      name: 'marketing_signup_outcomes_total',
      help: 'Marketing signups finished, by outcome and safe reason code',
      labelNames: ['outcome', 'reason'],
      registers: [registry],
    })
  : null

/** Tries that did not finish a signup, whether or not they count towards giving up. */
export const collectMetricsMarketingSignupRetry = registry
  ? new Counter({
      name: 'marketing_signup_retries_total',
      help: 'Marketing signup tries put back to wait, by safe reason code',
      labelNames: ['reason'],
      registers: [registry],
    })
  : null

/** Rings to the worker's queue: enqueued | failed. */
export const collectMetricsMarketingSignupEnqueue = registry
  ? new Counter({
      name: 'marketing_signup_enqueue_total',
      help: 'Rings to the marketing-signup queue, by result',
      labelNames: ['result'],
      registers: [registry],
    })
  : null

/** The whole queue was paused: credentials, list, throttling, daily quota or an outage. */
export const collectMetricsMarketingQueuePause = registry
  ? new Counter({
      name: 'marketing_queue_pauses_total',
      help: 'Automatic pauses of the marketing signup queue, by safe reason code',
      labelNames: ['reason'],
      registers: [registry],
    })
  : null

export interface MarketingQueueState {
  /** Longest wait among signups due now, while the queue is open; 0 otherwise. */
  overdueSeconds: number
  pausedByHandSeconds: number
  /** Why the queue is closed when only an operator can fix it (credentials, list); `null` otherwise. */
  blockedReason: string | null
  /** Since Constant Contact last renewed the tokens; 0 when sync is off or never authorized. */
  tokenAgeSeconds: number
}

interface StateGauge {
  name: string
  help: string
  labelNames?: string[]
  show: (gauge: Gauge, state: MarketingQueueState) => void
}

const STATE_GAUGES: StateGauge[] = [
  {
    name: 'marketing_signup_overdue_seconds',
    help: 'Longest wait of a due marketing signup while the queue is open',
    show: (gauge, state) => {
      gauge.set(state.overdueSeconds)
    },
  },
  {
    name: 'marketing_queue_paused_by_hand_seconds',
    help: 'How long the marketing queue has been paused by hand',
    show: (gauge, state) => {
      gauge.set(state.pausedByHandSeconds)
    },
  },
  {
    name: 'constant_contact_token_age_seconds',
    help: 'Time since the Constant Contact tokens were last renewed (0 when sync is off)',
    show: (gauge, state) => {
      gauge.set(state.tokenAgeSeconds)
    },
  },
  {
    name: 'marketing_queue_blocked',
    help: '1 while the marketing queue waits for an operator, by safe reason code',
    labelNames: ['reason'],
    show: (gauge, state) => {
      gauge.reset()
      if (state.blockedReason) gauge.set({ reason: state.blockedReason }, 1)
    },
  },
]

const STATE_LASTS_MS = 5 * 60 * 1000

/**
 * Gauges read from the database when Prometheus asks, at most once every 5 minutes
 * per worker: Prometheus collects every 30 s, and the alerts on them wait for hours.
 * Set by the 5-minute sweep instead, each value would go stale in every worker but
 * the one that ran it.
 */
export function publishMarketingQueueState(read: () => Promise<MarketingQueueState | null>): void {
  if (!registry) return

  // A scrape collects every gauge at once: they share one read, and each waits for it.
  let reading: Promise<MarketingQueueState | null> | null = null
  let lastRead: { state: MarketingQueueState; at: number } | null = null
  const readAndKeep = async () => {
    const state = await read()
    // A database that did not answer is asked again on the next scrape.
    if (state) lastRead = { state, at: Date.now() }
    return state
  }
  const currentState = () => {
    if (lastRead && Date.now() - lastRead.at < STATE_LASTS_MS) return lastRead.state

    reading ??= readAndKeep().finally(() => {
      reading = null
    })
    return reading
  }

  for (const { show, ...config } of STATE_GAUGES) {
    const gauge: Gauge = new Gauge({
      ...config,
      registers: [registry],
      async collect() {
        const state = await currentState()
        if (state) show(gauge, state)
      },
    })
  }
}
