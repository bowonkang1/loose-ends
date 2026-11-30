#!/usr/bin/env bash
# Developer tooling (Phase 6): build an offline Graphify code knowledge graph of Loose Ends.
#
# - Uses the official Graphify CLI (PyPI package "graphifyy", repository Graphify-Labs/graphify),
#   installed by YOU in an isolated environment, e.g.:
#     python3 -m venv ~/.venvs/graphify && ~/.venvs/graphify/bin/pip install "graphifyy[sql]"
#   Do not run `graphify install` (it adds assistant hooks); this script does not need it.
# - Copies an ALLOWLIST of source files to a temporary directory and indexes only that copy:
#   no .env, databases, records, traces, evaluation data or node_modules are ever read.
# - Code-only extraction (local tree-sitter AST): no API key, no LLM, nothing is uploaded.
#   The environment is cleared so no provider key can be picked up.
#
# Usage: GRAPHIFY_BIN=~/.venvs/graphify/bin/graphify scripts/graphify-architecture.sh [output-dir]
set -euo pipefail

BIN="${GRAPHIFY_BIN:-graphify}"
command -v "$BIN" >/dev/null || { echo "Graphify CLI not found; set GRAPHIFY_BIN (see header)" >&2; exit 1; }
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$(mktemp -d)}"
SRC="$OUT/loose-ends"
rm -rf "$SRC" && mkdir -p "$SRC"

ALLOW=(server/src client/src package.json server/package.json client/package.json server/tsconfig.json client/tsconfig.json client/vite.config.ts)
for p in "${ALLOW[@]}"; do
  [ -e "$ROOT/$p" ] || continue
  mkdir -p "$SRC/$(dirname "$p")"
  cp -R "$ROOT/$p" "$SRC/$p"
done
# Defense in depth: refuse to index anything that looks private.
if find "$SRC" \( -name '.env*' -o -name '*.db' -o -name '*.sqlite*' -o -name '*.jsonl' -o -path '*node_modules*' \) | grep -q .; then
  echo "refusing: private-looking files in the allowlisted copy" >&2; exit 1
fi

run() { (cd "$SRC" && env -i PATH=/usr/bin:/bin HOME="$OUT/.home" GRAPHIFY_QUERY_LOG_DISABLE=1 "$BIN" "$@"); }
mkdir -p "$OUT/.home"
run extract . --code-only
run cluster-only . --no-label
echo
echo "Graph: $SRC/graphify-out/ (graph.json, graph.html, GRAPH_REPORT.md)"
echo "Query: cd $SRC && $BIN explain \"agentRouter()\"   |   $BIN path \"proposalsRouter()\" \"applyIntentionChange()\""
