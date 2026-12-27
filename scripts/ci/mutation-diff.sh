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
  # Against the working tree, new files included: run before the commit, comparing
  # commits would skip exactly the change being checked.
  {
    git diff --name-only --diff-filter=AM "$(git merge-base "$BASE" HEAD)" -- 'src/**/*.ts'
    git ls-files --others --exclude-standard -- 'src/**/*.ts'
  } | grep -vE '\.spec\.ts$|\.contract\.ts$|\.d\.ts$|^src/(security|testing)/|/factories/|\.module\.ts$|^src/(app|server|worker|marketing-queue)\.ts$|^src/config/env/index\.ts$' || true
)

if [ "${#FILES[@]}" -eq 0 ]; then
  echo "[mutation] no mutable source files changed since $BASE — nothing to mutate"
  exit 0
fi

printf '[mutation] %s file(s) changed since %s:\n' "${#FILES[@]}" "$BASE"
printf '  %s\n' "${FILES[@]}"
node scripts/stryker-scoped.mjs "$(IFS=,; echo "${FILES[*]}")"
