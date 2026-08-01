#!/bin/sh
# Extracts ONE provider's entry from your real opencode auth.json into a
# separate, minimal file — narrower than either mounting the whole
# ~/.local/share/opencode directory or symlinking the whole auth.json.
#
# Runs entirely on the host, outside Terraform, on purpose: the key's
# actual value never gets read into anything Terraform tracks or writes
# to state.
#
# Usage:
#   ./extract-opencode-key.sh <provider-key-name>
#   ./extract-opencode-key.sh              # lists available keys, does nothing else
set -eu

SOURCE="${OPENCODE_AUTH_SOURCE:-$HOME/.local/share/opencode/auth.json}"
DEST_DIR="$(cd "$(dirname "$0")/.." && pwd)/auth-data"
DEST="$DEST_DIR/auth.json"

if ! command -v jq >/dev/null 2>&1; then
  echo "jq is required for this script (not present). Install it, or do the" >&2
  echo "equivalent filtering by hand: read $SOURCE, keep only the one key" >&2
  echo "you need, write the result to $DEST." >&2
  exit 1
fi

if [ ! -f "$SOURCE" ]; then
  echo "No auth.json found at $SOURCE — nothing to extract." >&2
  echo "Set OPENCODE_AUTH_SOURCE if it lives somewhere else on this host." >&2
  exit 1
fi

if [ $# -eq 0 ]; then
  echo "Available provider keys in $SOURCE:"
  jq -r 'keys[]' "$SOURCE"
  echo ""
  echo "Re-run with one of these: $0 <provider-key-name>"
  exit 0
fi

KEY="$1"
mkdir -p "$DEST_DIR"

# Fails loudly (non-zero exit, `null` never gets written) if the key
# doesn't exist, rather than silently producing an empty/misleading file.
if ! jq -e --arg k "$KEY" 'has($k)' "$SOURCE" >/dev/null; then
  echo "Key \"$KEY\" not found in $SOURCE." >&2
  echo "Run this script with no arguments to list what's actually there." >&2
  exit 1
fi

jq --arg k "$KEY" '{($k): .[$k]}' "$SOURCE" > "$DEST"
chmod 600 "$DEST"
echo "Wrote a minimal auth.json (key: $KEY only) to: $DEST"
echo "Point Terraform at it explicitly: host_auth_dir = \"$DEST_DIR\""
echo "(this skips auto-detection of your real ~/.local/share/opencode entirely)"
