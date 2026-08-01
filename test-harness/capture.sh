#!/bin/sh
# Snapshots ctx-squid's own on-disk index (not conversation content) into
# captures/<timestamp>/ for pairing with a manually-exported session
# transcript. Safe to run repeatedly; each run gets its own timestamped
# folder, nothing is overwritten.
#
# Two-tier store layout (as of the store.ts rewrite — content-addressed
# physical layer + per-session pointer tables, see README.md "Retention
# policy detail"): there is no longer a single index.json. Captures both
# content-index.json (physical layer, shared) and every
# sessions/*/index.json (one per session that's touched this store).
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
stamp="$(date +%Y%m%dT%H%M%S)"
dest="$here/captures/$stamp"
mkdir -p "$dest"

store="$here/.opencode/ctx-squid-store"
content_index="$store/content-index.json"
if [ -f "$content_index" ]; then
  cp "$content_index" "$dest/content-index.json"
  echo "captured: $dest/content-index.json"
else
  echo "no content-index.json found at $content_index — did the plugin run yet?" >&2
fi

if [ -d "$store/sessions" ]; then
  mkdir -p "$dest/sessions"
  found=0
  for session_dir in "$store"/sessions/*/; do
    [ -d "$session_dir" ] || continue
    session_id="$(basename "$session_dir")"
    if [ -f "$session_dir/index.json" ]; then
      mkdir -p "$dest/sessions/$session_id"
      cp "$session_dir/index.json" "$dest/sessions/$session_id/index.json"
      found=$((found + 1))
    fi
  done
  echo "captured: $found session pointer table(s) under $dest/sessions/"
else
  echo "no sessions/ directory found under $store — did the plugin run yet?" >&2
fi

cp "$here/.opencode/ctx-squid.jsonc" "$dest/ctx-squid.jsonc"
echo "captured: $dest/ctx-squid.jsonc"
echo ""
echo "Now export the opencode session transcript into: $dest/"
