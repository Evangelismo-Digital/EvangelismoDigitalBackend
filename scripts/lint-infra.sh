#!/usr/bin/env bash
# Static analysis of what is not TypeScript: the GitHub Actions workflows
# (actionlint: syntax, expressions, shellcheck of run steps; zizmor: security —
# script injection, over-broad permissions, credential persistence, unpinned
# actions), the Dockerfile (hadolint) and the Prometheus alerts (promtool, which
# also runs prometheus/alerts.test.yml). Pinned images, so a local run and CI
# agree; Renovate bumps them.
set -euo pipefail
cd "$(dirname "$0")/.."

ACTIONLINT_IMAGE=rhysd/actionlint:1.7.8
ZIZMOR_IMAGE=ghcr.io/zizmorcore/zizmor:1.16.3
HADOLINT_IMAGE=hadolint/hadolint:v2.14.0
# The version that will read these rules in production.
PROMETHEUS_IMAGE=$(grep -oE 'prom/prometheus:[^[:space:]]+' docker-compose.monitoring.yml)

echo '==> actionlint'
docker run --rm -v "$PWD:/repo" -w /repo "$ACTIONLINT_IMAGE" -color

echo '==> zizmor'
docker run --rm -v "$PWD:/repo:ro" -w /repo "$ZIZMOR_IMAGE" --offline --min-severity low .github/workflows

echo '==> hadolint'
docker run --rm -i -v "$PWD/.hadolint.yaml:/.config/hadolint.yaml:ro" "$HADOLINT_IMAGE" < Dockerfile

echo '==> promtool'
docker run --rm -v "$PWD/prometheus:/rules:ro" -w /rules --entrypoint promtool "$PROMETHEUS_IMAGE" check rules alerts.yml
docker run --rm -v "$PWD/prometheus:/rules:ro" -w /rules --entrypoint promtool "$PROMETHEUS_IMAGE" test rules alerts.test.yml
