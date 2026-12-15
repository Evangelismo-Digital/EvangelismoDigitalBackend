#!/usr/bin/env bash
# SonarQube in CI: a throwaway SonarQube Community, the default "Sonar way"
# profiles and quality gate, and a gate that judges THIS change.
#
#   bash scripts/ci/sonar-pr.sh <base-sha>    (coverage/lcov.info must exist)
#
# Every "Sonar way" condition is on new code, and a fresh server has no history:
# a single analysis would have no new code and pass whatever the change did.
# So the base commit is analysed first, dated at its own commit date, and made
# the new-code reference; then the head — whose lines SonarQube dates by git
# blame — so "new code" is exactly what the change committed after the base. Then the gate (and every security hotspot
# reviewed, scripts/sonar-report.mjs) must pass.
set -euo pipefail
cd "$(dirname "$0")/../.."

BASE_SHA="$1"
HEAD_SHA="$(git rev-parse HEAD)"
SONAR_NETWORK=evangelismo-sonar-network
SCANNER_IMAGE=sonarsource/sonar-scanner-cli:12.1.0.3233_8.0.1
SONAR_URL=${SONAR_URL:-http://localhost:9000}
PROJECT_KEY=evangelismo-digital-backend
BASE_DIR="$(mktemp -d)"
trap 'git worktree remove --force "$BASE_DIR" >/dev/null 2>&1 || true' EXIT

bash scripts/sonar.sh up
bash scripts/sonar.sh bootstrap
TOKEN="$(cat .sonar/token)"

scan() {
  local dir="$1"
  shift
  # Runs as the user who owns the checkout (the runner is uid 1001, the image's
  # user 1000): otherwise it cannot read the base worktree (mktemp, mode 700) or
  # write .scannerwork into the workspace. Its cache goes to a writable path,
  # and git is told to trust the mounted repository (it reads blame for new code).
  docker run --rm --network "$SONAR_NETWORK" -e SONAR_HOST_URL=http://sonarqube:9000 -e SONAR_TOKEN="$TOKEN" \
    --user "$(id -u):$(id -g)" -e SONAR_USER_HOME=/tmp/sonar-user-home \
    -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0='*' \
    -v "$dir:/usr/src" "$SCANNER_IMAGE" -Dsonar.projectBaseDir=/usr/src -Dsonar.working.directory=/tmp/scannerwork "$@"
}

echo "==> baseline: analysing the base commit ${BASE_SHA:0:12}"
git worktree add --detach "$BASE_DIR" "$BASE_SHA" >/dev/null
BASE_DATE="$(git show -s --format=%cd --date=format:%Y-%m-%dT%H:%M:%S%z "$BASE_SHA")"
# The baseline needs no test reports; a configured but missing generic
# test-execution report is a hard error, so the paths are blanked here.
# Waits for the server to finish processing it (`qualitygate.wait`), whatever the
# base's own gate says — only its existence matters, checked right after.
scan "$BASE_DIR" -Dsonar.projectVersion="base-${BASE_SHA:0:12}" -Dsonar.projectDate="$BASE_DATE" \
  -Dsonar.scm.disabled=true -Dsonar.qualitygate.wait=true -Dsonar.qualitygate.timeout=600 \
  -Dsonar.testExecutionReportPaths= -Dsonar.javascript.lcov.reportPaths= -Dsonar.eslint.reportPaths= || true

# New code = everything since the base analysis. ("Previous version", the
# default, counts nothing as new on a version's first analysis.)
ADMIN="admin:$(cat .sonar/admin-password)"
BASE_ANALYSIS="$(curl -fsS -u "$ADMIN" "$SONAR_URL/api/project_analyses/search?project=$PROJECT_KEY&ps=1" |
  node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const a=JSON.parse(d).analyses[0];if(!a){process.exit(1)}console.log(a.key)})")" ||
  { echo 'the base analysis was not recorded' >&2; exit 1; }
curl -fsS -u "$ADMIN" -X POST "$SONAR_URL/api/new_code_periods/set" \
  --data-urlencode "project=$PROJECT_KEY" --data-urlencode branch=main \
  --data-urlencode type=SPECIFIC_ANALYSIS --data-urlencode "value=$BASE_ANALYSIS"

echo "==> analysing the change ${HEAD_SHA:0:12}"
# CI ships the test-execution report inside the coverage artifact.
if [ -f coverage/test-execution.xml ]; then mkdir -p reports/sonar && cp coverage/test-execution.xml reports/sonar/; fi
mkdir -p reports/eslint
npx eslint src/ -f json -o reports/eslint/eslint-report.json || true
TEST_EXECUTION=()
[ -f reports/sonar/test-execution.xml ] || TEST_EXECUTION=(-Dsonar.testExecutionReportPaths=)
scan "$PWD" -Dsonar.projectVersion="head-${HEAD_SHA:0:12}" -Dsonar.qualitygate.wait=true -Dsonar.qualitygate.timeout=600 \
  "${TEST_EXECUTION[@]}"

node scripts/sonar-report.mjs
