# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Backend for "Evangelismo Digital" — a Fastify + TypeScript API on Node 20+, using Prisma (PostgreSQL + PostGIS) for persistence, Redis for rate-limiting/caching/distributed-locking, and BullMQ for background jobs. User-facing messages and comments are in Brazilian Portuguese; keep that convention when adding them.

### Prefer Existing Dependencies Over Custom Implementations

When given a task that requires implementing a technical feature, **always evaluate whether an existing solution should be reused before writing custom code**.

Follow this decision process:

1. **Inspect the current dependencies first.**
   Check the project's existing dependencies and determine whether any of them already provide the required functionality, either directly or through an appropriate API.

2. **If no existing dependency provides the functionality, research established libraries.**
   Search for well-known, reputable, actively maintained, and trustworthy libraries that can provide the required functionality and are compatible with the project's technology stack.

3. **Prefer established solutions over custom implementations.**
   If a suitable existing dependency is found, use it rather than implementing the functionality from scratch.

4. **Implement custom code only as a last resort.**
   Write a custom implementation **only when**:

   - no suitable existing dependency is already installed;
   - no reputable external library provides the required functionality; or
   - existing libraries were evaluated but do not satisfy the project's requirements.

5. **Do not add dependencies unnecessarily.**
   If an existing dependency already solves the problem, do not introduce another library. When considering a new dependency, evaluate its maintenance status, reputation, adoption, compatibility, security, license, and whether it is actively maintained.

The goal is to **reuse reliable existing solutions whenever possible and minimize unnecessary custom code and dependencies**.

## Commands

```bash
# Dev (uses .env, hot reload)
npm run dev                 # API server (src/server.ts)
npm run start:worker        # Background worker (src/worker.ts)

# Build & prod
npm run build               # tsup -> dist/server.js + dist/worker.js + dist/marketing-queue.js + dist/outbox-triage.js + dist/seed.js
npm run start:prod          # node dist/server.js

# Static checks
npm run typecheck           # tsc --noEmit
npm run lint                # eslint src/
npm run lint:fix
npm run format              # prettier --write
npm run format:check
npm run knip                # dead code / unused exports

# Quality & security analysis
npm run sonar               # SonarQube: start + provision + reports + scan + gate
npm run sonar:up            # just start the stack (docker-compose.sonar.yml)
npm run sonar:scan          # scan with the reports already on disk
npm run sonar:report        # re-read the last analysis without re-scanning
npm run sonar:reset         # wipe the volumes; next run re-provisions from code
npm run security:scan       # njsscan + Semgrep + Snyk + CodeQL + ESLint + Sonar, merged
npm run security:codeql     # CodeQL alone (same config/CLI as .github/workflows/codeql.yml)
npm run security:snyk       # Snyk Open Source (SCA); security:snyk:code for Snyk Code (SAST)
npm run security:audit      # npm audit
npm run test:security       # security regression suite (pentest seam 1; Docker Postgres + Redis)
npm run test:pentest        # black-box pentest: Schemathesis + OWASP ZAP on docker-compose.pentest.yml
npm run lint:infra          # actionlint + zizmor (workflows), hadolint (Dockerfile), promtool (alert rules + their tests)
npm run check:duplication   # jscpd — copy-paste detection (gate: 3%)

# Database (Prisma)
npm run db:generate         # prisma generate
npm run db:migrate:dev      # prisma migrate dev
npm run db:reset            # generate + migrate reset --force + seed
npm run db:seed
npm run db:deploy           # migrate deploy + generate + seed (prod)
```

Prisma 7: datasource URL, migrations path, and seed command live in `prisma.config.ts` (not in `schema.prisma`/`package.json`). It resolves the DB URL as `DATABASE_URL_LOCAL ?? DATABASE_URL` and uses `SHADOW_DATABASE_URL` for migrate drift detection. The config deliberately does **not** import `src/env` (full Zod validation would crash env-less CLI runs, e.g. CI's static job); it loads `dotenv/config` and reads `process.env` directly, falling back to an unroutable `.invalid`-host placeholder URL so non-connecting commands (`generate`, `validate`) work without env while connecting commands fail fast with a clear error.

### Tests (Vitest, project-based)

Test suites are defined as named **projects** in `vite.config.mts`. Run a project with `vitest run --project <name>`. Convenience scripts:

```bash
npm run test:unit:use-cases       # all use-case unit tests
npm run test:unit:users           # single domain (users, churches, forms, messaging, geo-provider, ...)
npm run test:unit:resilient-cache
npm run test:e2e                  # e2e controllers (needs Docker Postgres)
npm run test:e2e:users
npm run test:integration:cache        # Redis-only cache suite (in CI)
npm run test:integration:repositories # Postgres/PostGIS repository contract (in CI)
npm run test:integration:full         # all four integration projects (in CI)
npx vitest run --project integration-jobs  # Redis-only BullMQ scheduler suite (in CI)
npm run test:mail:live            # LIVE: sends two real e-mails (Brevo + Cloudflare relay) with the settings of .env; never in CI
npm run test:coverage
npm run test:ui

# Run a single test file directly:
npx vitest run --project unit-users src/modules/auth/services/reset-password.service.spec.ts
```

E2E projects use a custom Vitest environment (`prisma/vitest-environment-prisma/prisma-docker-environment.ts`) and require the Docker Postgres/Redis stack to be running (`docker-compose up`). When running the API on the host (`npm run dev`), Redis must be reachable at `localhost:6379` — the `redis` hostname only resolves inside the Docker network.

`unit-repositories` deliberately excludes `*.integration.spec.ts`: the Prisma/PostGIS contract suite used to be collected there, which made `npm run test:unit:all` — the Docker-free gate the pre-commit hook runs — fail the moment the database container stopped. It now runs as its own `integration-repositories` project, which **is** in both CI allowlists, so the coverage did not move, only the label.

Four integration projects gate every push and are listed in **both** `ci.yml` and `scripts/ci-local.sh` (keep them in lockstep): `integration-cache` (Redis only, `src/infra/cache`), `integration-jobs` (Redis only, `src/infra/outbox/jobs`), `integration-repositories` (Postgres only, `src/modules/**/repositories` and `src/infra/outbox/repositories`) and the catch-all `integration` (every other `*.integration.spec.ts`, Postgres + Redis, serial). The last one holds the outage suites: the real worker process killed mid-send, Redis restarting empty, Postgres cut or frozen (`src/worker-outages`, `src/api-outages`), every cleanup job at its exact limits (`cleanup-jobs`), and the church search with each provider failing (`nearest-churches-provider-outages`). Fake servers and proxies live in `src/testing`, which every tool treats as test code.

**Tests have their own data.** `.env.test` points at the database `evangelismodigital_test` and at Redis database 1 (`REDIS_DB`); the development data is never touched. `prepare-test-database.ts` creates and migrates it once per run, and `require-test-database.ts` refuses any database whose name does not end in `_test`, because the suites delete everything. Clean up with `deleteMany`, not `TRUNCATE` (about 2 s each here). Suites that share this database run one after another, never in parallel processes.

The CI coverage step uses an explicit project **allowlist** that omits `e2e-api-providers-fallback-strategy` and `e2e-users`, so those two projects do not run in CI. `e2e-api-providers-fallback-strategy` calls **live** geocoding APIs (LocationIQ, Nominatim, ViaCEP, BrasilAPI). One thing must be set up by hand before it can be green locally (point 1); point 2 is taken care of by the suite:

1. **A real LocationIQ token in `.env.test.local`** (gitignored). The tracked `.env.test` carries a deliberately fake token, and `.env.test` **beats `.env.local`** in Vite's `loadEnv` order (`.env` → `.env.local` → `.env.<mode>` → `.env.<mode>.local`, later wins) — so only `.env.test.local` overrides it. With the fake token LocationIQ answers `401 Invalid key`, which is RETRYABLE, so the chain falls through to Nominatim and Scenarios 4 and 7 (`expect(spyNominatim).not.toHaveBeenCalled()`) fail. That is visually identical to the quota flakiness in point 3, which is exactly why it went undiagnosed: the symptom was attributed to the rate limit and the token was never checked.
2. **A seeded database** — handled by the suite itself: its `beforeAll` runs `prisma db seed`, because the project runs against the shared `public` schema, which the other e2e suites truncate, and with an empty `churches` table every success scenario would answer 404 instead of 200. `e2e-routing-providers-live` (the live routing-matrix suite, also out of CI) seeds the same way.
3. Only then does the genuine flakiness apply: LocationIQ's free tier limits to ~2 req/s, so running the scenarios back-to-back can return HTTP 429 and fall through to Nominatim. Run the project in isolation and space executions out.

## Agent Quality & Mutation Testing Gauntlet

This is **non-negotiable** for any change to a controller, use-case/service, repository, provider, lib module, or BullMQ job handler. Write the tests before or alongside the code, and pass every gate below before declaring work complete.

### Layers

| Layer                        | Tooling here                                                                                                                                            | Objective                                                                                                                                             | Gate                                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 0 — Static & types           | `npm run typecheck`, `npm run lint`                                                                                                                     | no hallucinated syntax / API calls                                                                                                                    | 0 type errors; 0 lint **errors** (see Layer 4 note)                                                                    |
| 1 — Acceptance (Gherkin)     | `@amiceli/vitest-cucumber` + `supertest` — `npm run test:acceptance`                                                                                    | business intent from `features/*.feature` over the HTTP boundary                                                                                      | 100 % green steps; no pending/undefined step                                                                           |
| 2 — Unit & domain invariants | Vitest `unit-*` projects, in-memory doubles — `npm run test:unit`                                                                                       | boundaries, calculations, **every `err(...)` branch**, state machines                                                                                 | zero-I/O, < ~1 ms/test, 100 % pass                                                                                     |
| 3 — Property-based           | `fast-check` inside `*.spec.ts`                                                                                                                         | thousands of randomised inputs at pure functions (Result helpers, geo math, validators, template rendering)                                           | no falsifying case                                                                                                     |
| 4 — Structural & complexity  | `eslint` (`complexity`, `sonarjs/cognitive-complexity`, `max-lines-per-function`, `max-depth`, `max-params`, `import/no-cycle`), `npm run check:cycles` | no monolithic / tangled generated code                                                                                                                | Cyclomatic ≤ 6; cognitive ≤ 10; function ≤ 30 lines; `max-depth` ≤ 3; ≤ 5 params; no new circular deps                 |
| 4b — SonarQube               | `npm run sonar` (server in `docker-compose.sonar.yml`)                                                                                                  | the checks ESLint has no equivalent for: cognitive complexity on the dashboard, duplication, coverage and test-execution history, "new code" tracking | built-in **"Sonar way"** gate = OK (no new issues, new-code coverage ≥ 80 %, duplication ≤ 3 %); 0 unreviewed hotspots |
| 4c — Security findings       | `npm run security:scan` — njsscan + Semgrep security rulesets + Snyk (SCA + Code) + CodeQL + ESLint security rules + Sonar's security findings, merged  | vulnerable _patterns_ in the source (a different question from OSV's lockfile and gitleaks' diff)                                                     | 0 blocking findings; anything else justified in `security-suppressions.json`                                           |
| 5 — Mutation gauntlet        | Stryker — `npm run test:mutation:scoped -- "<changed globs>"`                                                                                           | kill deliberate bugs planted in the AST                                                                                                               | mutation score ≥ 85 % on the changed diff                                                                              |
| 6 — CI parity                | `npm run ci:local` (`scripts/ci-local.sh`)                                                                                                              | prove the change survives every gate CI applies, not just the ones you thought to run                                                                 | exit 0, all stages green — **mandatory, run serially**                                                                 |

The Layer 4 rules are `error` repo-wide — the legacy backlog was cleared, so a new violation fails `npm run lint`, `ci:static` and the `PostToolUse` hook alike. `npm run lint` already runs with `--max-warnings 0`; `npm run lint:complexity` is the same check under a name that says what it is for.

Beyond complexity, the ESLint config also enforces **no dead code** (`unused-imports`, `no-unused-vars` with `args: 'all'`, `sonarjs/no-dead-store`, `no-unnecessary-condition`, plus Knip for whole files/exports), **no deprecated code** (`@typescript-eslint/no-deprecated` for any `@deprecated` JSDoc, `n/no-deprecated-api` for Node built-ins the runtime itself deprecated), **Node/backend practice** (`no-floating-promises`, `no-misused-promises`, `n/no-sync`, `n/prefer-node-protocol`, `n/no-unsupported-features/*` checked against `engines.node`) and **security** (`eslint-plugin-security` + the `sonarjs` security rules). Type-aware rules require the TS program, so linting is slower than it used to be — that is the cost of `no-deprecated` and `no-floating-promises` working at all.

**Turning a rule off is a documented decision, never a shortcut.** Every disabled or scoped rule in `eslint.config.mjs`, `scripts/sonar-configure.mjs` and `sonar-project.properties` carries the finding count and the reason inline, and the full list with its rationale is in [`docs/sonarqube-quality-gate.md`](docs/sonarqube-quality-gate.md) — including the two cases where following the tool's advice would have introduced a bug. If you silence something, write down why, or a later reader cannot tell your judgement from an abandoned fix.

Layer 1 lives in `features/*.feature` (Gherkin) with step definitions colocated as `src/http/controllers/<area>/<area>.acceptance.spec.mts` — `.mts` because `@amiceli/vitest-cucumber` is ESM-only. See [`features/README.md`](features/README.md).

### Golden rules

- **Red-Green-Refactor.** Write the failing acceptance + unit tests first, run them, confirm they fail _for the reason you expect_, then write the minimum code to pass. Refactor only with the suite green.
- **Assertion rigor.** No hollow/tautological assertions — `expect(result).toBeDefined()` is not acceptable where a specific value or `Result`/state transition is required. A test that still passes when you delete the function body is not a test.
- **Fast-to-slow.** Never trigger Layer 5 (mutation) before Layers 0–2 are 100 % green. Mutation testing never runs in the inner loop or in the `Stop` gate — it is manual / CI.
- **Fail-fast.** On any layer failure, stop, fix the root cause, and re-run _that_ layer before moving on.
- Never mark a task complete with a failing or skipped test. If a test is genuinely wrong, say so and explain — do **not** silently delete it, weaken its assertion, or add `.skip`.

### Per-artefact requirements

- **Job handlers** additionally get unit cases for: success, `RETRYABLE` failure, permanent failure, idempotent re-delivery — plus an assertion that the relevant Prometheus counter moved.
- **Repositories / providers / adapters / controllers** additionally get a Layer 4 integration test (`npm run test:e2e`, real Docker Postgres + Redis) exercising real query behaviour and contract serialisation.
- **Regression**: every bug fix — including one you introduced and caught yourself mid-refactor — adds a
  test named for the **symptom**, colocated as `<symptom>.regression.spec.ts` next to the unit tests
  (`**/*.spec.ts` matches, so every `unit-*` project and both CI allowlists pick them up automatically).
  Requirements, all of them:
  - It must **fail on the pre-fix code.** Prove it: revert the fix, run the spec, restore. A regression
    test that has never been seen red is an assumption, not a guard.
  - Its file docblock states what broke, why it mattered, and which defect id it belongs to.
  - It carries a **counterweight** case asserting the fix did not overshoot — "does not cache transient
    failures" pairs with "still caches NOT_FOUND", or the next refactor satisfies it by doing nothing.
- Property-based tests belong on pure functions; no test may `sleep` — use fake timers. A test that waits
  on a real timer fails under load rather than on logic, which is worse than no test.

### The per-change gate

Run the **whole** checklist below after **every single change** — not once per task, not once per phase,
and not only when something feels risky. A "change" is any edit that lands in `src/`: a refactor, a
one-line fix, a renamed symbol, a new test double. Batching the verification to the end of a task is
what lets a regression ride along inside a larger diff and become expensive to locate.

This is not ceremony. In this repo the practice has already caught, among others: single-flight
silently breaking because an extracted helper added a microtask boundary; a `mapFetchThrow`
simplification destroying error classification; and a test double whose missing field would have made
a provider report itself as busy in production. None of those were suspected before the suite was run.

**Every** change ships with unit tests, integration tests, a regression test when it fixes a bug,
a clean SonarQube gate, a clean security report, mutation testing, and a green `ci:local`. None of these steps is conditional or optional, and none may
be skipped because a change "looks small" — the point is to prove no bug was introduced, and that proof
is worth least exactly where you were most confident. Run all of it:

1. `npm run typecheck`
2. `npm run lint` — and `npx eslint --max-warnings 0 <each changed .ts>` (Layer 4)
3. `npm run test:unit:all && npm run test:acceptance`
4. `npm run test:integration` (e2e) — plus `npm run test:integration:cache`,
   `npm run test:integration:repositories` and `npm run test:integration:full` when the change
   touches a repository, provider/adapter, cache, controller, or anything wired to Redis/Postgres
5. `npm run knip` — no unused file, export, type or dependency (the no-dead-code gate ESLint cannot
   see across module boundaries)
6. `npm run sonar` — quality gate OK, **zero** open issues, zero unreviewed hotspots. Reads back as
   `reports/sonar/SONAR-REPORT.md`, which lists every finding as `file:line` with its rule, so it is
   worth reading rather than just passing. From a warm server `npm run sonar:reports && npm run
sonar:scan` is enough
7. `npm run security:scan` — zero blocking findings in `reports/security/SECURITY-REPORT.md`. Fix
   them; if one is genuinely a false positive, record it in `security-suppressions.json` with a
   justification that explains _why that point is safe_. Never silence the tool
8. `npm run test:mutation:scoped -- "<changed src globs>"` — kill every survivor (boolean flip,
   boundary operator, deleted return) with a targeted test.
   **Use the `:scoped` script, not `test:mutation -- --mutate`.** Stryker's CLI `--mutate`
   _replaces_ the `mutate` array from `stryker.conf.mjs` instead of intersecting with it, and that
   array is where the exclusions live (`!src/**/*.spec.ts` and friends). Passing `--mutate` by hand
   therefore starts planting mutants in the **spec files themselves**; nothing asserts on a test's
   own source, so those mutants survive and drag the score under the gate for a reason unrelated to
   your change. Measured here: the provider chain scored **45.68 %** that way and **97.07 %** with
   the exclusions restored — same code, same tests. `scripts/stryker-scoped.mjs` re-appends them
   straight from the config so the two cannot drift.
   Other flags still apply: repeating `--mutate` **overrides** rather than appends (pass one
   comma-separated list), and `--incremental false` is parsed as a config filename — use
   `--incrementalFile <path>` to scope a run. Forward extra Stryker flags after a bare `--`:
   `npm run test:mutation:scoped -- "src/x/**/*.ts" -- --incrementalFile /tmp/run.json`.
   A full unscoped `npm run test:mutation` is a **report, not a gate** (stryker.conf.mjs says so):
   it legitimately sits below 85 % because untested wiring like the `make*` factories, `app.ts` and
   `metrics-server.ts` is in the denominator with no unit tests behind it
9. **`npm run ci:local`** — the final gate. Mirrors every CI job (security scanners, coverage, tsup
   build, Docker image + smoke test) **and runs steps 6 and 7 itself**, so it is the one command that
   proves the whole set. Must exit 0. It catches what the `PostToolUse` hook cannot: the hook only
   formats and lints files edited through Edit/Write, so anything written by a script reaches CI
   unformatted unless `ci:local` says otherwise

`npm run verify` chains steps 1–3 only; it is not a substitute for 4–9.

**`ci:local` must be run serially.** It manages the compose stack itself and binds port 3333, and it
aborts if anything already answers there (`scripts/ci-local.sh:140`). Two overlapping invocations —
or a `npm run dev` left running — will fail the run for reasons unrelated to the code.

A test that passes the moment you write it has proved nothing yet. Confirm each new test fails
against the un-fixed code (revert the fix, or hand-plant the mutant, then restore) before treating it
as a gate. Where a suite fails for environmental reasons — Docker down, a rate-limited live API —
prove it by reproducing the same failure on a clean tree (`git stash`) rather than assuming.

## Autonomous operation

This repo has **no** `.claude/settings.json` and no `.claude/settings.local.json`, by design. Permissions, permission mode, hooks, and remote control are dictated **exclusively** by the user-level `~/.claude/settings.json`. Do not create a project-level settings file (or reintroduce `defaultMode` anywhere in the repo) — project settings outrank user settings and would override the global configuration.

`.claude/hooks/` holds two scripts. They **are** wired — from the user-level `~/.claude/settings.json`, never from a project settings file — and each command is guarded so it only runs when `$CLAUDE_PROJECT_DIR` is this repository; in any other project the hook exits 0 immediately.

- **`format-and-typecheck.sh`** (`PostToolUse` on `Edit|Write`, timeout 120 s) — on every `src/**/*.ts` write: Prettier, then eslint `--max-warnings 0` (Layers 0 + 4), then `tsc --noEmit`. Exit 2 hands the failure back to the agent to fix.
- **`gate.sh`** (`Stop`, timeout 900 s) — refuses to finish while typecheck, lint, or unit tests are red; also runs acceptance + e2e when the Docker stack is up. Has a per-session anti-loop guard. Mutation testing is intentionally not in this gate.

Editing the scripts changes what runs; adding or removing a hook means editing `~/.claude/settings.json` (or `/hooks`). The hooks are a safety net, not the plan — still run the pre-completion checklist explicitly, since Layer 5 (mutation) never fires from a hook.

The agent does **not** run `git add` / `git commit` / `git push` — changes are left unstaged for the user to review and commit.

## SonarQube & the security report

The SonarQube stack lives in `docker-compose.sonar.yml` — deliberately a separate compose file and project from `docker-compose.yml`, because the app stack is torn up and down by the e2e suite while SonarQube is expensive to start (Elasticsearch) and holds the issue history that makes the gate's "new code" conditions mean anything.

The instance is provisioned **from code** (`scripts/sonar-configure.mjs`), idempotently, with the **defaults**: the built-in "Sonar way" quality profiles (`ts`, `js`, `docker`, `yaml`) and the built-in "Sonar way" quality gate — the project owner's decision (2026-12-14); the earlier custom `Evangelismo Way`/`Evangelismo Strict` setup is recorded as history in `docs/sonarqube-quality-gate.md`. CI runs the same defaults on a throwaway server per run (`scripts/ci/sonar-pr.sh`: base commit analysed first, then the change, so the new-code gate judges the change). Credentials live in `.sonar/` (gitignored, `0600`): the default `admin/admin` is rotated to a generated password on first boot, and an analysis token is stored alongside it.

`scripts/sonar-report.mjs` reads the analysis back into `reports/sonar/SONAR-REPORT.md` (plus machine-readable JSON) and exits non-zero on a failing gate — that is what makes it usable as a pipeline stage rather than a dashboard someone remembers to open.

**Snyk** runs in two parts. _Snyk Open Source_ (SCA) is active and gating — it uses a different advisory database from OSV-Scanner and caught `fast-uri` CVE-2026-84292/84394 that OSV did not report. _Snyk Code_ (SAST/taint) requires the entitlement to be enabled for the organization in the Snyk console; without it the CLI returns `SNYK-CODE-0005`/403 and the stage is reported as **not run** rather than clean. Locally the scan authenticates the way the MissionApp projects do — the OAuth login `npm run snyk -- auth` stores in `~/.config/configstore/snyk.json` (`snyk whoami --experimental` is the check) — or with `SNYK_TOKEN`; a token goes in `.env.security` (gitignored, `0600`), not `~/.bashrc`, whose stock interactivity guard makes exports invisible to every non-interactive shell, hook and CI runner. CI uses the `SNYK_TOKEN` repository secret. Test files are excluded from Snyk Code in `.snyk` (its `/test` hardcoded-credential rules flagged 75 fixtures and nothing else; CodeQL still scans tests), and Snyk Code ignores `// deepcode ignore` comments, so a false positive there is fixed or excluded by path with the reason in `.snyk`.

**CodeQL** runs as an advanced-setup workflow (`.github/workflows/codeql.yml`, `security-and-quality` suite, JavaScript/TypeScript + GitHub Actions) and locally through `scripts/codeql-scan.sh`, which downloads the **same pinned CLI bundle** (SHA-256 verified) into `~/.cache/codeql/<version>` and reads the **same** `.github/codeql/codeql-config.yml` — bump the version in both places together, and never also switch on GitHub's "default setup" (it rejects uploads from an advanced workflow). False positives are suppressed in source with `// codeql[<query-id>] <reason>` on the line above the alert; that only works because the config adds `AlertSuppression.ql` under `packs: javascript:` — the key must be the base language, the `javascript-typescript` alias is silently ignored. `security-report.mjs` counts only CodeQL's security-tagged rules and treats in-source suppressions like `security-suppressions.json` entries. Entries in that file may carry `expires` (ISO date) — use it for anything accepted only until a fix leaves the 7-day quarantine, mirroring `ignoreUntil` in `osv-scanner.toml`.

**Renovate** (`renovate.json`, the Mend Renovate GitHub App) proposes dependency updates: npm (non-major grouped weekly), GitHub Actions and container images pinned by digest, the scanner images pinned in scripts and workflows, a monthly lockfile refresh, a dependency dashboard, no automerge, and a 7-day `minimumReleaseAge` mirroring `.npmrc`'s `min-release-age`. Dependabot version updates were removed; Dependabot **security** alerts/updates stay on in the repository settings (they do not honour the release age — check a proposed version's publish date before merging). Validate config changes with `npx --package renovate renovate-config-validator --strict renovate.json`.

**The Snyk CLI** is Snyk's standalone executable, pinned and SHA-256 verified by `scripts/snyk.sh` (`npm run snyk -- <args>`), not the `snyk` npm package — that wrapper bundles a vulnerable `semver` no release of it fixes. Bump the version and its checksums together.

**Snyk in CI** has its own job (`snyk`: Open Source + Code, high/critical fail, SARIF to code scanning, `snyk monitor` on main) and Snyk Container runs in the `docker` job. `scripts/ci/snyk.sh` fails **closed** on vulnerabilities and **open** when Snyk itself cannot run (no token on a fork PR, quota or credits exhausted, outage) — a warning in the job summary instead.

## Penetration testing

Details: [`docs/pentest.md`](docs/pentest.md). Two blocking suites, never against a deployment:

- `npm run test:security` — the **security regression suite** (`src/security/*.security.spec.ts`, Vitest project `security`, Docker Postgres + Redis): OWASP API Top 10 attacks over HTTP. Every request uses its own client address (`freshIp()` in `src/security/support.ts`). A new class of attack goes here; every pentest finding becomes a test here before its fix.
- `npm run test:pentest` — the **black-box pentest** (`scripts/pentest/run.sh`): `docker-compose.pentest.yml` (production image, fresh PostGIS/Redis, `scripts/pentest/provider-stub.mjs` in place of every third-party API), Schemathesis (anonymous/admin/member) and a full OWASP ZAP active scan from the OpenAPI document; fails on any Schemathesis check or a ZAP High alert not accepted in `scripts/pentest/zap-accepted.json`. A route with a token needs `security: BEARER_AUTH` in its schema; a new third-party API needs a stub route.

`TRUST_PROXY` decides who may set `X-Forwarded-For` (default: nobody; production `loopback,uniquelocal` behind the host's reverse proxy, port 3333 published on loopback only); analytics takes the visitor's address from it only behind a valid proxy secret (`clientAddress`). `API_DOCS_ENABLED` serves `/docs` (default: everywhere but production).

The scan is deliberately **not** `--all-projects`: that walks the `.stryker-tmp` mutation sandboxes, whose stale lockfiles produced 102 findings against versions the project no longer uses.

**Dependency advisories** are gated by OSV-Scanner. Accepted ones are baselined in `osv-scanner.toml`, each with the reason _and_ its re-check command — two of the current three cannot be fixed or even overridden, because `snyk` ships `global-agent`/`roarr` as `bundleDependencies` and npm cannot rewrite what lives inside a package's own tarball. Read the header there before adding or removing an entry; OSV also prints "has unused ignores" for entries that are in fact working, so cross-check against the "Filtered N vulnerabilities" line rather than deleting on that message alone.

**Duplication** is gated by `jscpd` (`npm run check:duplication`, threshold 3 % in `.jscpd.json`), because SonarQube's token-level CPD misses restructured copy-paste: it scored the project at 0.7 % while two provider chains were 21 % duplicated.

**Snyk Code** adds semantic/taint analysis — it follows user-controlled values through the call graph, reaching injection and traversal bugs that only appear when source and sink are several functions apart. It needs a credential: the `snyk auth` login or `SNYK_TOKEN` locally, the `SNYK_TOKEN` repository secret in CI. Without one the stage **skips loudly** and the report marks it as not-run, because a report that certifies a scan which never happened is worse than a red pipeline.

`scripts/security-scan.sh` answers a different question from the scanners that were already here: OSV-Scanner reads the lockfile, gitleaks reads the diff, Semgrep's language packs read for correctness. This one reads the **source for vulnerable patterns** and merges njsscan, Semgrep's security rulesets, ESLint's security rules and Sonar's security findings into one list deduplicated by `file:line`. Suppressions go in `security-suppressions.json` with a justification.

Full decision record, including every rule that was switched off and why: [`docs/sonarqube-quality-gate.md`](docs/sonarqube-quality-gate.md).

## CI (`.github/workflows/ci.yml`)

Node is pinned via `.nvmrc`. Jobs: static checks (typecheck, lint, format check, `prisma validate`, Knip, type coverage ≥ 98.3 %, lockfile-lint, and `npm run lint:infra`: actionlint + zizmor on the workflows, hadolint on the Dockerfile, promtool on the alert rules and their tests), secret scan (gitleaks), SAST (Semgrep OSS), security findings (`security-code` — njsscan + Semgrep security rulesets + Snyk + ESLint, the server-free half of the local security stage; CodeQL is skipped there because its own workflow, `codeql.yml`, runs it and uploads to the Security tab), dependency vulnerabilities (OSV-Scanner — accepted/deferred advisories are baselined in `osv-scanner.toml` with reasons; revisit rather than treat as permanent), license compliance (Trivy), Snyk (own job), tests + coverage (unit, integration, e2e, **acceptance**, **security** — with a coverage floor in the thresholds flags), **mutation** on the PR's changed files (`scripts/ci/mutation-diff.sh`, ≥ 85 %), **SonarQube** (Sonar way, `scripts/ci/sonar-pr.sh`), the **black-box pentest**, build verification (tsup), Docker build validation with a container smoke test plus Trivy and Snyk Container image scans, and — on main only — **publish-image**: the image pushed to `ghcr.io/<owner>/evangelismo-digital-backend` with SBOM and provenance, signed keylessly with cosign. Deploying stays manual (`deploy.sh`). Every checkout sets `persist-credentials: false` (zizmor).

### Local CI gate (git hooks)

Husky hooks (installed automatically by `npm install` via the `prepare` script) enforce a tiered local gate:

- **pre-commit** (~1–2 min): `lint-staged` (ESLint + Prettier autofix on staged files), gitleaks scan of the staged diff, whole-project typecheck, and all unit-test projects (`npm run test:unit:all` — no Docker needed).
- **pre-push** (~8–15 min): `npm run ci:local` (`scripts/ci-local.sh`) — a 1:1 mirror of every CI job, including the security scanners (Docker images pinned to the same versions as ci.yml), the drift check + unit/e2e suite with coverage, the tsup build (into gitignored `.ci-local/dist`, since `dist/` is tracked), and the Docker image build + `/health/` smoke test. Requires Docker; starts the compose stack itself; refuses the smoke test if something else is on port 3333.

Both hooks source `.husky/use-nvmrc-node.sh` first, which puts the `.nvmrc` Node at the front of `PATH` so they run on the same version as CI rather than whatever the developer's shell defaults to. It resolves the version directory instead of sourcing `nvm.sh`, because git runs hooks under `/bin/sh` (dash on Debian/WSL) where loading nvm is slow and unreliable; it is a no-op for anyone on fnm/volta/asdf, warns when the running version still differs, and `HUSKY_SKIP_NODE_PIN=1` turns it off. Without it the hooks silently used a different Node **and npm** than every other command.

Keep `scripts/ci-local.sh` and `ci.yml` in lockstep when changing either (the vitest project allowlist especially). Escape hatch for emergencies: `--no-verify` — but the branch will still fail on GitHub, so prefer fixing locally. Note `ci:local` is slow mostly because of its last stage: the Docker image build plus smoke test can take ~35 min cold, a few minutes warm.

## Path aliases

Imports use `tsconfig.json` path aliases (also resolved in tests via `vite-tsconfig-paths`): `@config/*` (`src/config/*`), `@common/*` (`src/common/*`), `@infra/*` (`src/infra/*`), `@modules/*` (`src/modules/*`), `@tps/*` (`src/@types/*`), and `app` (`src/app.ts`).

## Architecture

NestJS module-based organization with clean-architecture layering: **`src/modules/<feature>/` (`controllers/` → `services/` → `repositories/`)**, backed by cross-cutting primitives in **`src/common/`**, environment config in **`src/config/`**, and technical adapters in **`src/infra/`**. Feature modules (`health`, `auth`, `users`, `forms`, `churches`, `analytics`) are composed in `src/app.module.ts`.

### Result pattern (central convention)

This codebase does **not** throw for expected failures across the service/repository boundary. Instead it uses a `Result<T, E>` discriminated union (`src/common/utils/result.ts`):

- Return success with `ok(value)`, failure with `err(appError)`.
- Guard with `isOk(result)` / `isErr(result)`. On failure, propagate by returning the failure result as-is (`if (isErr(x)) return x`).
- Repositories return `Result<T, AppError>`; services return `Result<Response, AppError>`.
- Controllers unwrap the result and, on failure, delegate to `HttpErrorMapper.map(result.error, reply)`.

When adding a service or repository method, keep this style — never throw a domain/expected error; return `err(...)`.

### Error hierarchy

All app errors extend `AppError` (`src/common/errors/app-error.ts`), which carries an `ErrorType` (maps to HTTP status via `toHttpStatus`), a user-safe `body` (`code`/`message`/`issues`), and an optional `failureMode` (`RETRYABLE` | `NOT_FOUND`) used by resilient provider chains.

- `DomainError` — safe, user-facing; sent to the client as-is by both `HttpErrorMapper` and the global error handler. Domain-specific error subclasses live in their owning `src/modules/<feature>/errors/`.
- `InfrastructureError` / `SystemError` — logged fully, captured in Sentry, and **sanitized** before reaching the client.

`HttpErrorMapper` (`src/common/filters/http-error-mapper.filter.ts`, used in controllers) only serializes `DomainError`; it **rethrows** infrastructure/system/unknown errors so the global Fastify error handler (`src/common/filters/error-handler.filter.ts`) sanitizes them. That plugin is the single place handling `ZodError`, `SyntaxError`, `DomainError`, `AppError`, Fastify internal errors, and unknowns.

### Dependency wiring (factories)

Services are hand-wired via `make*` factory functions in `src/modules/<feature>/factories/` (and `src/infra/mail/factories/`, `src/infra/outbox/factories/`). Controllers call the factory, not constructors directly. A factory constructs the Prisma repository, its `PrismaErrorMapper` (with a domain-specific error-mapping table from `src/modules/<feature>/repositories/errors/`), and any collaborating services. There is no DI container.

### HTTP plugin pipeline

`src/app.ts` registers plugins in a deliberate order (each documented inline): async-context (ALS with per-request `requestId` via uuidv7) → CORS → rate-limit → security-headers → `healthModule` (`/health`) → cookie → JWT → request-lifecycle (JWT extraction, `userId` population, logging) → request-deadline → error-handler → `appModule`. Feature modules are registered in `src/app.module.ts` by prefix (`/auth`, `/users`, `/forms`, `/churches`, `/analytics`).

The rate-limit plugin keeps **Redis as the single source of truth** — `@fastify/rate-limit` with the built-in `redis:` store, no local fallback and no second counting algorithm — and runs `skipOnError: true`. With `skipOnError: false` a Redis that merely got slow returned HTTP 500 to every caller, because the rate-limiter connection is deliberately impatient (`commandTimeout: 100`, `enableOfflineQueue: false`, `maxRetriesPerRequest: 0`): the limiter became the outage it exists to prevent. Failing open is the accepted trade, and it is only acceptable because it is **loud** — the plugin swallows the store error silently and offers no hook on it, so `RateLimitHealthProbe` (`src/infra/rate-limiter/rate-limit-health-probe.ts`) PINGs that same connection on a bounded interval (`REDIS_RATE_LIMIT_HEALTH_INTERVAL_MS`, 1 s–5 min, default 15 s) and publishes `http_rate_limit_redis_up` plus `http_rate_limit_infra_degraded_total` / `_recovered_total`. It probes on the rate limiter's own connection on purpose: a more forgiving client would report "Redis up" during exactly the slow-Redis incident this exists to catch. Alerts `HttpRateLimitSkippedRedisDown` (gauge at 0) and `HttpRateLimitFlapping` live in `prometheus/alerts.yml`, with two panels on the _Fastify HTTP & BullMQ_ dashboard. Note the opposite decision in `RedisRateLimiter`, which fails **closed** for outbound provider quotas: the reasoning for each is in the two files.

Request context (`requestId`, `userId`) flows through `AsyncLocalStorage` (`src/infra/logger/async-local-storage.ts`, exposed via `getRequestId()`/`getUserId()` from `@infra/logger`), so logging and Sentry scoping stay request-isolated without threading params.

### Resilient providers (geo / address / church-routing)

External API integrations under `src/infra/providers/` use a two-level resilience design:

- **Decorator** (`*.decorator.ts`) wraps a raw provider with per-provider Redis rate-limiting, timeouts, and error mapping, translating raw failures into `AppError`s tagged with a `FailureMode`.
- **Resilient chain** (`ResilientGeoProvider`, etc.) holds an ordered list of decorated providers and advances to the next only when the current one fails with `failureMode === RETRYABLE`; it bails immediately on `NOT_FOUND` or untagged errors. **Routing is driven entirely by `error.failureMode` — no `instanceof` branching.**

When adding a provider, implement the raw interface, wrap it in the decorator, and add it to the chain; declare its `failureMode` on the errors it produces rather than special-casing in the chain.

### Background jobs (outbox, mail worker, scheduled maintenance)

`src/worker.ts` is a separate process. For e-mail and cleanups it runs:

1. **The dispatch worker** (`outbox-dispatch-worker`), which runs `OutboxProcessor` as soon as the API saves an event: it claims the event (`PENDING → SENDING`, one conditional UPDATE) and puts its e-mail in the mail queue. The job carries only the event's `publicId`.
2. **The mail worker** (`@infra/mail/workers/mail-worker`), which sends the e-mail and settles the event in Postgres.
3. **The recovery cycle** (`outbox-recovery-worker`, every 30 s, one at a time in the whole system): dispatches what is due and nobody picked up, and takes over an e-mail left in `SENDING` for 5 minutes, after checking that no job for it is alive. It goes slower the fuller the mail queue is.
4. **Scheduled maintenance**, on BullMQ **Job Schedulers** (`maintenance-scheduler`, `maintenance-worker`).

**One outbox event is one e-mail.** A form saves two events in its transaction, one for the visitor (Brevo) and one for the staff (Cloudflare relay). Success erases the event; a permanent refusal makes it `FAILED`; anything else sends it back to `PENDING` with a `next_attempt_at` (5 cycles over about 80 minutes, 3 tries in each). **Postgres is the truth**: Redis can be lost at any time. `outbox-settlement.ts` holds the only code that makes an event `FAILED`, so each failure is counted and reported once.

**What the provider answered decides, not the status of the job** (`mail-provider-error.ts`, `send-outcome.ts`): `rejected` fails this e-mail; `quota` and `refused` (wrong key, unauthorised IP, missing setting) pause the whole **channel** in `mail_channel_control` without spending an attempt; `unavailable` tries again. A quota pause ends by itself. A credentials pause ends when a single e-mail, tried every 15 minutes, is accepted. Password resets are the only events that expire: each one lost counts in `outbox_events_expired_total` and alerts.

**Sent once.** `send-guard.ts` remembers in Redis that an e-mail went out; what it writes after the send never throws, because a Redis error there must not send the e-mail again. Brevo also gets an idempotency key, stable until it refuses the e-mail; the real API refuses the second e-mail with the same key (checked by `npm run test:mail:live`).

**Suppressed addresses** (`email_suppressions`, fed by `POST /webhooks/brevo`) get nothing: the event is erased and counted. One exception, by the owner's decision: a password reset still goes to an address that marked us as spam or was blocked, because its owner asked for it.

Operators use `npm run outbox:triage` (`list`, `retry <id>`, `retry-all`, `purge-failed [days]`, `suppressed`, `unsuppress <e-mail>`).

**Schedules.** Four, with stable ids in `QUEUE.SCHEDULER_IDS`: the 5-minute sweep, and three daily cleanups at 06:00, 07:00 and 08:00 **UTC** (`CRON_SCHEDULES`; 03:00, 04:00 and 05:00 in Brasília). Each is **one job with its phases inside**. Every phase that finishes is written to `maintenance_runs`; a worker that starts runs at once the daily cleanups whose hour passed without them (`maintenance-catch-up.ts`) and publishes the stored dates, so a restart does not hide a late cleanup.

**Failure policy** (`maintenance-worker.ts`): every phase runs even when an earlier one fails — a failing phase must not block the next — and the handler only decides afterwards. If any phase failed and attempts remain, it throws so BullMQ retries with backoff; on the final attempt it logs, reports to Sentry and swallows, leaving the next scheduled tick as the safety net. Sentry therefore sees terminal failures only, matching the mail worker's policy. One consequence to know: a swallowed final attempt completes rather than fails, so `bullmq_jobs{state="failed"}` never shows maintenance — `outbox_cron_failures_total{phase,outcome}` does, and the `MaintenancePhase*` alerts in `prometheus/alerts.yml` fire on it. A phase must **throw** on failure, and answer `{ completed: false }` when it ran out of time or another worker held the lock: only a finished phase counts as done (MAINTENANCE-01). `MaintenanceCleanupOverdue` covers the rest, firing when a phase has not finished for 26 h.

**What is erased, and when.** Outbox events after 14 days (7 when failed for good), login records after 6 months (184 days), unused password-reset links once expired, finished signups after 24 h and dead ones after 30 days, visits after 425 days and visitors idle for 395. Forms are kept, by the owner's decision. Finished mail jobs leave Redis at once: they hold the message, and a kept job blocks every later dispatch of the same event (MAIL-01).

**Horizontal scaling.** Scheduled work is now safe under N pods: a Job Scheduler lives in Redis, every pod upserts the same id, and BullMQ emits one job per tick regardless of pod count. No leader election needed — the claim is proven in `maintenance-scheduler.redis-integration.spec.ts`. Redis saves nothing to disk, so `restoreOnReconnect` writes the schedules and queue limits again on every reconnection. New events reach exactly one worker through the `outbox-dispatch` queue. `OutboxSignal`, the pub/sub it replaced, is still in the code but nothing uses it.

### Consent-gated marketing signup (Constant Contact)

`POST /forms/submit-form` accepts an optional `marketingOptIn`; **only the JSON boolean `true`** counts. It is saved on the form (`marketing_opt_in`, `marketing_opt_in_at`) and as a `marketing_consents` row in the same transaction (`src/modules/marketing`); a returning address still gets 409, but its opt-in is saved and delivered. The **worker** alone talks to Constant Contact (`src/infra/providers/constant-contact`).

**Postgres is the truth; BullMQ only rings the worker.** A job carries just an id, every job completes, and retries are decided by `domain/signup-retry-policy.ts`, never by BullMQ `attempts`. A signup is borrowed with one conditional UPDATE on the database's clock (2-minute lease, try counted when borrowed), so any number of workers is safe; pauses live in `marketing_queue_control`. Limits are global to the queue (`setGlobalConcurrency`, `setGlobalRateLimit`) and re-applied at start and by the `marketing_recovery` phase of the 5-minute sweep, which also renews the tokens ahead of expiry. **`settleExistingContact` runs before every signup call**: a late try must never put back someone who unsubscribed after opting in. The daily `marketing_erase_finished` phase erases finished rows.

`CTCT_ENABLED=1` turns delivery on; a misconfiguration disables only the integration. The suites never reach the provider: `.env.test` blanks the credentials and points `CTCT_API_BASE_URL`/`CTCT_AUTH_TOKEN_URL` at an unroutable host; `npm run test:ctct:live` (read-only) is the only exception. Operators use `npm run marketing:queue`. Runbook: [`docs/constant-contact.md`](docs/constant-contact.md).

### Consent for religious information (LGPD)

`decisaoPorCristo` is religious, so sensitive, information. It is kept only with `religiousDataConsent: true` in the same request ("Sou maior de 18 anos e autorizo…"); otherwise the use case stores, answers and e-mails it as `false`, and the contact still goes through. The proof is on the form: `religious_data_consent`, `_at` and `_text_version` (text and version in `src/modules/forms/constants/religious-data-consent.ts`; bump it with the frontend copy). Forms from before this rule have a decision and no consent.

### Repositories & testing doubles

Each aggregate colocates its repository interface (`*-repository.interface.ts`), contract runner (`*.contract.ts`), Prisma implementation (`prisma-*.repository.ts`), and in-memory test double (`in-memory-*.repository.ts`) inside `src/modules/<feature>/repositories/` (or `src/infra/outbox/repositories/`). Prisma repositories receive a `DatabaseContext` (`@infra/database/prisma/database-context`) and one or more `PrismaErrorMapper`s that translate Prisma errors into typed `AppError`s.

## Config & environment

- Env is validated/typed centrally via `@config/env/index` (Zod). Add new env vars there and to `.env.example`.
- Rate limits for every route group are env-driven (`HTTP_RATE_LIMIT_*`).
- Zod is configured for Portuguese locale (`z.config(z.locales.pt())` in `app.ts`).
- Sentry is initialized first thing in both `server.ts` and `worker.ts` (no-ops without `SENTRY_DSN`).
- PostGIS is required (used for nearest-church geospatial queries); the DB image is `postgis/postgis`.
- Metrics: both `server.ts` and `worker.ts` start a dedicated Prometheus endpoint via `src/metrics-server.ts`, toggled by `METRICS_ENABLED` (ports `METRICS_API_PORT`/`METRICS_WORKER_PORT`, default 9091/9092). On shutdown the metrics server is stopped **last** so telemetry stays available while the app drains; `stopMetricsServer` is a safe no-op if it never started.
- Observability stack (Prometheus/Grafana/Alertmanager, `fastify-metrics`/`prom-client`): the compose file is `docker-compose.monitoring.yml`, alert rules are `prometheus/alerts.yml`, dashboards are under `grafana/`, and the counters/gauges are declared in `src/infra/metrics/` (one module per area — `outbox-metrics.ts`, `email-metrics.ts`, `bullmq-metrics.ts`, `analytics-metrics.ts`, `lock-metrics.ts`). `scripts/verify-monitoring.sh` checks the stack end to end.
- Mail goes out through two HTTP senders, chosen by the event type: `brevo-mail-sender.ts` (visitors) and `cloudflare-worker-mail-sender.ts` (staff, through `infra/cloudflare-email-worker`, the only place that knows the staff addresses: its `STAFF_DESTINATIONS` secret). Never log an address, a name or a decision: log the event's `publicId`.
- SMTP (`src/infra/mail/nodemailer-mail-sender.ts`) is still in the code but no event uses it. nodemailer runs **pooled** (`SMTP_POOL_*`), because the worker sends in batches and one connection per message makes a batch slow enough to outlive the job lock. Sending is wrapped in a cockatiel `SamplingBreaker` configured from its own `SMTP_CIRCUIT_BREAKER_*` vars — deliberately _not_ the `CIRCUIT_BREAKER_*` shared with the providers, whose traffic profile is nothing alike and whose kill switch would otherwise disable the mail breaker too. Opening the circuit also drops the cached transporter, since the pooled sockets of an SMTP that just failed in series are not worth keeping. Nothing is lost while the circuit is open: the failure reaches the mail worker, which turns it into a BullMQ retry, and the event stays in the outbox.
- Email templates are **React Email** (`src/infra/mail/templates/react/*.tsx`, shared `layout.tsx`), rendered with `@react-email/render` from the dispatch strategies. React escapes interpolation by construction, which is the security property the old raw template literals lacked — the rendering specs next to each strategy assert it, each paired with a counterweight so that over-escaping (which mangles accented Brazilian names) fails too. The plaintext part still comes from the `*-text.ts` templates. `knip.json` must keep following `.tsx` or the dead-code gate stops seeing these files.
- Deployment: `Dockerfile` (multi-stage; prod image only copies `@prisma/client`/`.prisma` from node_modules), `docker-compose.prod.yml` and `deploy.sh`, which checks the settings before touching anything and fails if the API or the worker does not become healthy. Production refuses to start with a secret copied from `.env.example` (`src/config/env/example-secrets.ts`).
