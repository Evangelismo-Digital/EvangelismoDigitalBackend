#!/usr/bin/env bash
# One Snyk scan for CI, failing CLOSED on vulnerabilities and OPEN on Snyk itself.
#
#   bash scripts/ci/snyk.sh <name> <snyk args...>
#   e.g. bash scripts/ci/snyk.sh open-source test --severity-threshold=high
#
# Snyk's exit codes: 0 nothing at or above the threshold, 1 vulnerabilities
# found, 2 the CLI failed (no or invalid token, exhausted test quota or credits,
# network), 3 nothing Snyk can scan. Only 1 fails the job. A missing token, a
# spent quota or an outage must not block every PR — the same dependencies are
# also checked by OSV-Scanner and Trivy, which need no account — so those warn
# loudly in the job summary instead.
set -uo pipefail

name="$1"
shift
mkdir -p reports/snyk
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"

warn() {
  echo "::warning title=Snyk $name not run::$1"
  echo "- ⚠️ Snyk $name: not run — $1" >>"$summary"
}

# CI authenticates with SNYK_TOKEN; a developer machine with the OAuth login
# of `npm run snyk -- auth` (as scripts/security-scan.sh accepts) runs it too.
if [ -z "${SNYK_TOKEN:-}" ] && ! bash scripts/snyk.sh whoami --experimental >/dev/null 2>&1; then
  warn 'no Snyk credential (SNYK_TOKEN unset and no `snyk auth` login)'
  exit 0
fi

bash scripts/snyk.sh "$@" 2>&1 | tee "reports/snyk/$name.log"
code=${PIPESTATUS[0]}

case "$code" in
  0) echo "- ✅ Snyk $name: no issue at or above the threshold" >>"$summary" ;;
  1)
    echo "- ❌ Snyk $name: vulnerabilities at or above the threshold" >>"$summary"
    exit 1
    ;;
  3) warn 'no supported files to scan' ;;
  *)
    reason=$(grep -m1 -iE 'limit|quota|credit|auth|token|network|timeout|error' "reports/snyk/$name.log" || echo "exit code $code")
    warn "$reason"
    ;;
esac
exit 0
