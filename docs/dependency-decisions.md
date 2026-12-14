# Dependency Decisions

This is an append-only ADR (Architecture Decision Record) log for dependency choices, complying with step 5 of the rule in `CLAUDE.md`.

## Category C Rejections (2026-09-10)

These are evaluations of existing libraries that were rejected in favor of custom code, recorded so they are not silently redone.

### C1. `neverthrow` vs `core/shared/result.ts`

- **Decision**: **REJECT**
- **Reason**: `neverthrow` is the established Result library for TypeScript, but its value is its combinator API (`.map`, `.andThen`, `ResultAsync`). This codebase uses an `if (isErr(x)) return x` propagation style mandated by `CLAUDE.md`. Adopting `neverthrow` would mean either a mechanical rename that gains nothing or rewriting control flow in ~349 files. The local implementation is 23 lines with no defect and no maintenance cost.
- **Re-evaluate when**: The team adopts combinator-style chaining as the house convention.

### C2. `@epic-web/cachified` vs `ResilientCache`

- **Decision**: **REJECT as a replacement**
- **Reason**: `ResilientCache` is a cache fused with the codebase's `Result`/`AppError` vocabulary, `failureMode`-driven negative-TTL policy, detached-`Deadline` single-flight semantics, and cockatiel breaker/bulkhead composition. Cachified models none of those.
- **Re-evaluate when**: Provider latency makes stale-while-revalidate necessary. In that case, implement natively and keep the rejection.

### C3. `redlock` vs `DistributedLock`

- **Decision**: **REJECT**
- **Reason**: The `redlock` library implements the multi-node Redlock algorithm. This deployment has one Redis instance, so the quorum machinery is pure overhead. Moreover, Redlock's safety is disputed. The existing `DistributedLock` is a correct single-instance lock (`SET NX PX`).
- **Re-evaluate when**: Redis becomes a multi-node cluster where the algorithm's guarantees actually apply.

### C4. `ua-parser-js` vs `user-agent-parser.ts`

- **Decision**: **REJECT**
- **Reason**: `ua-parser-js v2` dropped MIT for dual AGPLv3 + commercial "PRO" licensing, making it incompatible with a closed-source backend without a paid license. A hand-rolled parser is kept because only three coarse buckets are needed.
- **Re-evaluate when**: Never on license grounds. Move to UA Client Hints (`Sec-CH-UA-Platform`, etc.) if fidelity must improve.

### C5. `undici` / native `fetch` vs `axios`

- **Decision**: **REJECT**
- **Reason**: Node 22 ships with native `fetch` and `undici`, but `axios@1.20.0` is actively maintained and this codebase's error classification is built on it (`isAxiosError` mappings). Switching rewrites the error taxonomy the resilient-provider chain routes on, for no capability gain.
- **Re-evaluate when**: `axios` becomes unmaintained, or the error taxonomy is being rewritten anyway.

## fastify 5.12.9 inside the 7-day quarantine (2026-12-14)

**Decision (project owner):** install `fastify` 5.12.9 three days after its
release, an explicit exception to `.npmrc`'s `min-release-age=7`. Every other
dependency stays under the quarantine.

**Why:** 5.12.8 carries four advisories, two HIGH — memory amplification from
bodies sent in tiny chunks (a cheap denial of service) and an authentication-hook
rejection that the request chain can run past when the client disconnects early
(CVE-2026-135218, CVE-2026-133326, CVE-2026-147697, CVE-2026-147708). 5.12.9 is
the only fix, published by the fastify team itself, for a direct, internet-facing
dependency; the quarantine guards against a compromised release of an obscure
package, and here the risk of waiting was the larger one.

**In the same change** (all past the quarantine): axios 1.22.0, nodemailer 10.4.1
(its dated suppression removed), and overrides msgpackr 2.1.4 (bullmq),
domutils 4.1.0 (html-to-text / @react-email/render), effect 3.22.1
(@prisma/config), cross-spawn 7.1.1, glob 14.0.6 with minimatch 11.0.10.
pg-protocol's NUL-byte advisory has no fix and is not reachable (connection
parameters come only from the server's environment): suppressed in
`security-suppressions.json` until 2027-01-31.
