#!/usr/bin/env bash
# SonarQube in CI: a throwaway SonarQube Community, the default "Sonar way"
# profiles and quality gate, and a gate that judges THIS change.
#
#   bash scripts/ci/sonar-pr.sh <base-sha>    (coverage/lcov.info must exist)
#
# Every "Sonar way" condition is on new code, and a fresh server has no history:
# a single analysis would have no new code and pass whatever the change did.
# So the base commit is analysed first, dated at its own commit date, then the
# head — whose lines SonarQube dates by git blame — so "new code" is exactly the
# lines committed after the base. Then the gate (and every security hotspot
# reviewed, scripts/sonar-report.mjs) must pass.
set -euo pipefail
cd "$(dirname "$0")/../.."

BASE_SHA="$1"
HEAD_SHA="$(git rev-parse HEAD)"
SONAR_NETWORK=evangelismo-sonar-network
SCANNER_IMAGE=sonarsource/sonar-scanner-cli:12.1.0.3233_8.0.1
BASE_DIR="$(mktemp -d)"
trap 'git worktree remove --force "$BASE_DIR" >/dev/null 2>&1 || true' EXIT

bash scripts/sonar.sh up
bash scripts/sonar.sh bootstrap
TOKEN="$(cat .sonar/token)"

scan() {
  local dir="$1"
  shift
  docker run --rm --network "$SONAR_NETWORK" -e SONAR_HOST_URL=http://sonarqube:9000 -e SONAR_TOKEN="$TOKEN" \
    -v "$dir:/usr/src" "$SCANNER_IMAGE" "$@"
}

echo "==> baseline: analysing the base commit ${BASE_SHA:0:12}"
git worktree add --detach "$BASE_DIR" "$BASE_SHA" >/dev/null
BASE_DATE="$(git show -s --format=%cd --date=format:%Y-%m-%dT%H:%M:%S%z "$BASE_SHA")"
scan "$BASE_DIR" -Dsonar.projectVersion="base-${BASE_SHA:0:12}" -Dsonar.projectDate="$BASE_DATE" \
  -Dsonar.scm.disabled=true -Dsonar.qualitygate.wait=false

echo "==> analysing the change ${HEAD_SHA:0:12}"
mkdir -p reports/eslint
npx eslint src/ -f json -o reports/eslint/eslint-report.json || true
scan "$PWD" -Dsonar.projectVersion="head-${HEAD_SHA:0:12}" -Dsonar.qualitygate.wait=true -Dsonar.qualitygate.timeout=600

node scripts/sonar-report.mjs
