#!/usr/bin/env bash
# Unregister antigravity-zh plugin from ~/.gemini/config/plugins.json and clear state cache.
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

find_node() {
  local candidates=()
  if [[ "$(uname -s)" == "Darwin" ]]; then
    candidates+=("$HOME/Library/Application Support/Antigravity/bin/agy-node")
  else
    candidates+=("${XDG_CONFIG_HOME:-$HOME/.config}/Antigravity/bin/agy-node")
  fi
  for bin in "${candidates[@]}"; do
    if [[ -x "$bin" ]]; then
      printf '%s\n' "$bin"
      return 0
    fi
  done
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  echo "Error: Neither Antigravity's bundled agy-node nor system node (>=22) was found." >&2
  exit 1
}

NODE_BIN="$(find_node)"
"$NODE_BIN" "$SRC/scripts/manage.mjs" uninstall "$@"
