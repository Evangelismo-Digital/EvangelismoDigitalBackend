#!/usr/bin/env bash
# Layer 5 on a pull request: Stryker on the source files the PR adds or changes
# (stryker.conf.mjs `thresholds.break`: 85 %). Specs, factories and the other
# exclusions in stryker.conf.mjs stay excluded — scripts/stryker-scoped.mjs
# re-appends them.
#
#   bash scripts/ci/mutation-diff.sh [base-ref]   # default: origin/main
set -euo pipefail
cd "$(dirname "$0")/../.."

BASE="${1:-origin/main}"
mapfile -t FILES < <(
  git diff --name-only --diff-filter=AM "$BASE...HEAD" -- 'src/**/*.ts' \
    | grep -vE '\.spec\.ts$|\.d\.ts$|^src/security/|/factories/|\.module\.ts$|^src/(app|server|worker)\.ts$|^src/config/env/index\.ts$' || true
)

if [ "${#FILES[@]}" -eq 0 ]; then
  echo "[mutation] no mutable source files changed since $BASE — nothing to mutate"
  exit 0
fi

printf '[mutation] %s file(s) changed since %s:\n' "${#FILES[@]}" "$BASE"
printf '  %s\n' "${FILES[@]}"
node scripts/stryker-scoped.mjs "$(IFS=,; echo "${FILES[*]}")"
