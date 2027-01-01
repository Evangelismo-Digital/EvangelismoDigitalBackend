# Integration test suite (opt-in)

A Layer-4 integration suite that runs the real infrastructure — **Docker Postgres

- Docker Redis (incl. pub/sub and BullMQ)** — with only the outermost external
  hops stubbed:

* **HTTP** to the geocoding/address APIs is stubbed at the `@lib/http/axios`
  `createHttpClient` boundary (no `nock`/`msw` dependency).
* **SMTP** is stubbed at the `NodemailerMailSender` boundary.

Everything between (resilient provider chains + decorators, the Redis
rate-limiter, `ResilientCache`, `DistributedLock`, `OutboxSignal` pub/sub, the
outbox processor, the BullMQ mail-job processor, the Fastify pipeline, Prisma
transactions) runs for real.

## Running it

```bash
docker compose up -d            # Postgres + Redis
npm run db:migrate:dev          # once, if the schema is stale
npm run test:integration:full   # vitest --project integration
```

The catch-all `integration` project is **not** in the CI allowlist
(`.github/workflows/ci.yml`) or `scripts/ci-local.sh`, and `npm run test:unit` /
`npm run verify` do not touch it. Files are named `*.integration.spec.ts` and
collected by the `integration` vitest project (`vite.config.mts`), which uses the
Docker prisma environment and runs files **serially**
(`fileParallelism: false`) because they share one Redis keyspace and the Fastify
singleton.

**Three narrower integration projects DO run in CI**, split out because each
needs only one piece of infrastructure and is therefore cheap enough to gate
every push. They are listed in **both** allowlists — keep them in lockstep:

| Project                    | Needs         | Scope                 | Pattern                       |
| -------------------------- | ------------- | --------------------- | ----------------------------- |
| `integration-cache`        | Redis only    | `src/lib/infra/cache` | `*.redis-integration.spec.ts` |
| `integration-jobs`         | Redis only    | `src/lib/infra/jobs`  | `*.redis-integration.spec.ts` |
| `integration-repositories` | Postgres only | `src/repositories`    | `*.integration.spec.ts`       |

So the file suffix decides the project: `*.redis-integration.spec.ts` under a
scoped directory runs in CI, while a plain `*.integration.spec.ts` outside
`src/repositories` lands in the opt-in catch-all.

Each spec cleans up after itself (deletes the Postgres rows and Redis keys it
created); there is no per-test schema isolation, so keep new specs to
self-cleaning, prefix-scoped keys.

## Coverage map

| Spec                                                                        | Exercises against real infra                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `lib/infra/cache/resilient-cache.integration.spec.ts`                       | `getOrFetch` miss→fetch→envelope in Redis, hit served from Redis, in-flight dedup, negative caching of non-retryable errors, no-caching of `RETRYABLE`, circuit breaker at `maxPendingFetches`, `generateKey` stability                                                                                                                                |
| `lib/infra/distributed-lock/distributed-lock.integration.spec.ts`           | `SET NX PX` acquire + TTL, contention → `null`, owner-only `renew`/`release` via the Lua guards, stale release does not delete a re-acquired lock, key independence                                                                                                                                                                                    |
| `lib/infra/rate-limiter/redis-rate-limiter.integration.spec.ts`             | real `rate-limiter-flexible` token bucket: per-provider quota + refill after the window, bucket independence, fail-open when Redis is unreachable; plus the `@fastify/rate-limit` plugin returning 429 per-IP over a real Redis store                                                                                                                  |
| `lib/infra/events/outbox-signal.integration.spec.ts`                        | `publishNewItem` → subscriber receives `(publicId, event)` on the real channel, listener swap on re-subscribe (exactly-once), unrelated channels ignored, `publishNewItem` swallows a torn-down publisher                                                                                                                                              |
| `src/infra/outbox/repositories/prisma-outbox.repository.integration.spec.ts` | the outbox contract on real Postgres, the same one the in-memory double passes: claim, retry, expiry, cleanup batches, backlog (`integration-repositories`) |
| `src/infra/mail/workers/mail-delivery.integration.spec.ts` | the whole path of an e-mail, from the saved event to a fake Brevo or Cloudflare over HTTP, with the real workers, Postgres and Redis: refusals, quota, refused credentials and the probe, suppression, expiry, duplicates, recovery |
| `src/infra/outbox/jobs/outbox-triage-command.integration.spec.ts` | `npm run outbox:triage` as a real process |
| `src/infra/mail/mail.live.spec.ts` | **opt-in, never in CI** (`npm run test:mail:live`): the real Brevo and the real relay. Sends two real e-mails; the refusals it provokes send nothing |
| `src/deploy-script.integration.spec.ts` | `deploy.sh` with fake `docker` and `git` commands |
| `http/controllers/forms/forms.integration.spec.ts`                          | `POST /forms/submit-form`: 201 + form row + two `PENDING` outbox events (visitor and staff) in one transaction (no `ipAddress` in the persisted payload), the events queued after the commit, 409 on duplicate email, 400 on invalid bodies, **transaction rollback** leaves no orphan form row when the outbox insert fails                                                    |
| `providers/address-provider/resilient-address-provider.integration.spec.ts` | the address chain + resilient decorators + real Redis rate-limiter: fast path, advance past `RETRYABLE` (HTTP 429) with real backoff, all-404 → `InvalidCepError`, all-429 → last `RETRYABLE` error, a real rate-limit rejection short-circuits a downstream provider — the deterministic counterpart of `api-providers-fallback-strategy.e2e.spec.ts` |
| `lib/infra/cache/resilient-cache.redis-integration.spec.ts`                 | the Redis-only cache suite that runs in CI (`integration-cache`)                                                                                                                                                                                                                                                                                       |
| `lib/infra/jobs/maintenance-scheduler.redis-integration.spec.ts`            | **the claim of the Job Scheduler migration**: four schedulers registered with the right cron patterns, two "pods" upserting the same ids keep four and not eight, one job per tick, idempotent re-registration, distinct ids stay distinct (`integration-jobs`, in CI)                                                                                 |
| `lib/mail/nodemailer-mail-sender.integration.spec.ts`                       | the REAL nodemailer against an in-process SMTP server over `node:net` — verify, delivery, body parts, sequential and parallel sends through the pool, refused connection. Guards the nodemailer 9→10 major and the pooling config; opt-in, not in CI                                                                                                   |
| `repositories/prisma/prisma-analytics-repository.integration.spec.ts`       | analytics persistence against real Postgres (`integration-repositories`, in CI)                                                                                                                                                                                                                                                                        |
| `repositories/prisma/prisma-churches-repository.integration.spec.ts`        | the PostGIS nearest-church queries against real Postgres (`integration-repositories`, in CI)                                                                                                                                                                                                                                                           |
