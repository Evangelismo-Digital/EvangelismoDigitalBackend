/**
 * Layer 5 — Mutation Testing Gauntlet.
 *
 * Run scoped to the changed diff, e.g.:
 *   npx stryker run --incremental --mutate "src/use-cases/outbox-event/**\/*.ts"
 *
 * `thresholds.break` enforces the "mutation score >= 85% on the modified diff"
 * rule for scoped runs. A full unscoped `npm run test:mutation` is a report, not
 * a gate, and may legitimately sit below 85 on untested legacy code.
 */
export default {
  packageManager: 'npm',
  testRunner: 'vitest',
  // Dedicated config: fast hermetic unit specs only (no Docker / live-API e2e).
  vitest: { configFile: 'vitest.stryker.config.mts' },
  mutate: [
    'src/**/*.ts',
    '!src/**/*.spec.ts',
    '!src/**/*.contract.ts',
    '!src/testing/**',
    '!src/**/*.acceptance.spec.mts',
    '!src/**/*.d.ts',
    '!src/server.ts',
    '!src/app.ts',
    '!src/app.module.ts',
    '!src/modules/**/*.module.ts',
    '!src/worker.ts',
    '!src/marketing-queue.ts',
    // Narrowed from `!src/env/**`: `index.ts` validates and THROWS at import, so
    // mutating it breaks every run before a test executes. That does not apply
    // to the pure helpers beside it, and excluding the whole directory left the
    // blank-variable normalisation ungated.
    '!src/config/env/index.ts',
    '!src/@types/**',
    '!src/infra/mail/templates/**',
    '!src/**/factories/**',
    // Attack toolkit of the security regression suite (test code, not product code).
    '!src/security/**',
  ],
  reporters: ['html', 'clear-text', 'progress'],
  htmlReporter: { fileName: 'reports/mutation/index.html' },
  incremental: true,
  incrementalFile: 'reports/mutation/stryker-incremental.json',
  thresholds: { high: 90, low: 80, break: 85 },
}
