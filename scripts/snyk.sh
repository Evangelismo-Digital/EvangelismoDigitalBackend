#!/usr/bin/env bash
# The Snyk CLI, as Snyk's standalone executable: pinned, SHA-256 verified, cached.
#
#   bash scripts/snyk.sh <snyk args...>     e.g. `npm run snyk -- auth`, `... test`
#
# Not the `snyk` npm package: that is only a wrapper which downloads this same
# executable, and its own dependency tree bundles a vulnerable semver
# (GHSA-rfgr-cjwv-66j6, via global-agent) that no release of the wrapper fixes.
# The executable has no npm dependencies. Authentication is the usual one:
# SNYK_TOKEN, or the login `npm run snyk -- auth` stores.
#
# Bumping: change VERSION and the four checksums, from
# https://downloads.snyk.io/cli/v<VERSION>/<asset>.sha256 — keep the 7-day
# release age the rest of the dependencies follow.
set -euo pipefail

VERSION=1.1309.1

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) ASSET=snyk-linux SHA256=728976a87371c5c631bd51a2d6f7d8dfcdcb59033cb020894c2ea85acb498d15 ;;
  Linux-aarch64 | Linux-arm64) ASSET=snyk-linux-arm64 SHA256=f24207b461e084421101b2dab14911dae81c1f4436f726f5f244c8da7df02cf0 ;;
  Darwin-x86_64) ASSET=snyk-macos SHA256=1e9c42628e6976c635d7b972ed38522f795dcf6f020db8962978d9e6f653af89 ;;
  Darwin-arm64) ASSET=snyk-macos-arm64 SHA256=03feb7b157a1ed52703a2e58863c7f101055de8dfcbe839c4b5c6b5dcefae527 ;;
  *)
    echo "scripts/snyk.sh: no pinned Snyk CLI for $(uname -s) $(uname -m)" >&2
    exit 2
    ;;
esac

DIR="${XDG_CACHE_HOME:-$HOME/.cache}/snyk-cli/$VERSION"
BIN="$DIR/$ASSET"

verify() { echo "$SHA256  $1" | sha256sum -c --status 2>/dev/null || echo "$SHA256  $1" | shasum -a 256 -c --status 2>/dev/null; }

if [ ! -x "$BIN" ] || ! verify "$BIN"; then
  mkdir -p "$DIR"
  curl -fsSL --retry 3 -o "$BIN.download" "https://downloads.snyk.io/cli/v$VERSION/$ASSET"
  verify "$BIN.download" || {
    echo "scripts/snyk.sh: checksum mismatch for $ASSET $VERSION — refusing to run it" >&2
    rm -f "$BIN.download"
    exit 2
  }
  chmod +x "$BIN.download"
  mv "$BIN.download" "$BIN"
fi

exec "$BIN" "$@"
