import { DAYS_PER_WEEK, SECONDS_PER_DAY, SECONDS_PER_MINUTE } from '@common/constants/time'

/** Half an hour — short because it depends on our own database, not an API. */
const PERMANENT_TTL_MINUTES = 30
const NEGATIVE_TTL_MINUTES = 30
export const CACHE_CONFIG = {
  /**
   * Ceiling for a single Redis round-trip inside a cached lookup.
   *
   * The cache used to read before its clock started and write after it stopped,
   * so a degraded Redis could add its own `commandTimeout` (1s) at each end on
   * top of the fetch budget. Both ends are now bounded by this instead.
   */
  REDIS_OP_BUDGET_MS: 300,

  /**
   * The single cache layer for the "find the nearest church" flow. Keyed by
   * CEP + routing profile and holding the finished answer (church list and its
   * origin) — never intermediate values. FETCH_TIMEOUT_MS is the budget for the entire
   * chain (address -> geocode -> KNN -> routing matrix).
   */
  NEAREST_CHURCHES: {
    /**
     * Versioned: bump it whenever the cached response changes meaning, so
     * entries written by the previous release are never read back — they would
     * otherwise be served for up to DEFAULT_TTL_SECONDS. v2: `totalFound` counts
     * the churches returned, walking routes avoid ferries, and the church
     * addresses were normalised (2026-10-25). v3: the response carries `origin`,
     * the point the routes start from (2026-10-25). v4: nearby churches expose
     * `denomination`, `phone`, `email`, and `website` (2026-12-29). Old keys simply expire.
     */
    PREFIX: 'cache:nearest-churches:v4:',
    DEFAULT_TTL_SECONDS: SECONDS_PER_DAY * DAYS_PER_WEEK,

    /**
     * The CEP could not be resolved to coordinates (NOT_FOUND). This is the
     * negative cache that shields the address/geocoding APIs — ViaCEP,
     * BrasilAPI, AwesomeAPI, LocationIQ, Nominatim — from being re-asked about
     * a CEP that does not exist. A nonexistent CEP stays nonexistent, so this
     * is deliberately long; a day still lets a newly registered CEP through.
     */
    NOT_FOUND_TTL_SECONDS: SECONDS_PER_DAY,

    /**
     * Coordinates resolved fine, but no church qualifies (PERMANENT). This
     * depends on our own database rather than a third-party API, so it is kept
     * short: a newly registered church shows up within half an hour.
     */
    PERMANENT_TTL_SECONDS: SECONDS_PER_MINUTE * PERMANENT_TTL_MINUTES,

    /** Fallback for any other cacheable failure. */
    NEGATIVE_TTL_SECONDS: SECONDS_PER_MINUTE * NEGATIVE_TTL_MINUTES,

    MAX_PENDING_FETCHES: 500,

    /**
     * Ceiling for the shared fetch behind one key (address → geocode → KNN →
     * routing matrix).
     *
     * Deliberately just inside `HTTP_DEADLINE_POLICIES.churches.nearest` (8s):
     * the fetch is detached from any single caller, so it needs its own bound,
     * and giving up fractionally before the route budget means a waiting caller
     * sees the fetch's answer rather than its own timeout.
     *
     * Was 15s, which — with an unbounded Redis read and write at either end —
     * put the real ceiling near 17s for a synchronous client-facing GET.
     */
    FETCH_TIMEOUT_MS: 7_500,
  },
} as const
