#!/usr/bin/env bash
# Static analysis of what is not TypeScript: the GitHub Actions workflows
# (actionlint: syntax, expressions, shellcheck of run steps; zizmor: security —
# script injection, over-broad permissions, credential persistence, unpinned
# actions) and the Dockerfile (hadolint). Pinned images, so a local run and CI
# agree; Renovate bumps them.
set -euo pipefail
cd "$(dirname "$0")/.."

ACTIONLINT_IMAGE=rhysd/actionlint:1.7.8
ZIZMOR_IMAGE=ghcr.io/zizmorcore/zizmor:1.16.3
HADOLINT_IMAGE=hadolint/hadolint:v2.14.0

echo '==> actionlint'
docker run --rm -v "$PWD:/repo" -w /repo "$ACTIONLINT_IMAGE" -color

echo '==> zizmor'
docker run --rm -v "$PWD:/repo:ro" -w /repo "$ZIZMOR_IMAGE" --offline --min-severity low .github/workflows

echo '==> hadolint'
docker run --rm -i -v "$PWD/.hadolint.yaml:/.config/hadolint.yaml:ro" "$HADOLINT_IMAGE" < Dockerfile
