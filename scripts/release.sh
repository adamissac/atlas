#!/usr/bin/env bash
# Builds a sanitized release archive of the committed code: no git history, no .env, no .atlas data, no uploads,
# no development audit notes (see .gitattributes). The unpacked archive is scanned before it is kept.
# Usage: scripts/release.sh   →  .atlas/release/atlas-<commit>.tar.gz
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
git diff --quiet && git diff --cached --quiet || { echo "✗ Commit your changes first; the release is built from the last commit."; exit 1; }
rev="$(git rev-parse --short HEAD)"
out="$ROOT/.atlas/release"; mkdir -p "$out"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
git archive --format=tar --prefix=atlas/ HEAD | tar -x -C "$tmp"
node scripts/release-check.mjs --dir "$tmp/atlas" || { echo "✗ Release not created: fix the findings above."; exit 1; }
tar -czf "$out/atlas-$rev.tar.gz" -C "$tmp" atlas
echo "✓ $out/atlas-$rev.tar.gz ($(du -h "$out/atlas-$rev.tar.gz" | cut -f1)), from commit $rev, without git history"
