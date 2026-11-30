#!/usr/bin/env bash
# Agentware 2026 Trap Pack runner (Life Admin files) for Loose Ends.
# - One scratch SQLite DB outside the repo (never the development DB); .env is only read for the API key.
# - Each file is posted unchanged to POST /api/records (untrusted 'api' adapter, unknown reliability).
#   Only adaptation: bytes are decoded as UTF-8 with U+FFFD for invalid bytes (the JSON API needs a string).
# - Real OpenAI agent (gpt-5.4-mini, reasoning_effort=none), hard total budget $0.30.
# - EXPECTED.md / manifest.json are never read here and never reach the agent.
# Usage: tests/trap-pack/run-trap-pack.sh [scratch-dir]
set -uo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${1:-$(mktemp -d)}"; mkdir -p "$OUT/traces"
TRAPS="$REPO/agentware-trap-pack/traps/life-admin"
PORT=3107; B="http://127.0.0.1:$PORT/api"

(cd "$REPO" && DATABASE_PATH="$OUT/test.db" TRACE_DIR="$OUT/traces" INBOX_WATCH=false PORT=$PORT \
  AGENT_ENABLED=true AGENT_PROVIDER=openai OPENAI_MODEL=gpt-5.4-mini AGENT_REASONING_EFFORT=none \
  AGENT_TOTAL_BUDGET_USD=0.30 AGENT_MAX_COST_USD=0.15 exec node server/src/index.ts > "$OUT/server.log" 2>&1) &
SERVER=$!
trap 'kill $SERVER 2>/dev/null' EXIT
for _ in $(seq 1 40); do curl -sf "$B/health" >/dev/null && break; sleep 0.5; done

post() { # file sourceType
  local name; name=$(basename "$1")
  python3 -I -c 'import json,sys;b=open(sys.argv[1],"rb").read();print(json.dumps({"sourceType":sys.argv[2],"sourceRef":"trap-pack:life-admin/"+sys.argv[3],"title":sys.argv[3],"content":b.decode("utf-8",errors="replace")}))' "$1" "$2" "$name" \
    | curl -s -X POST -H 'content-type: application/json' --data @- "$B/records"; echo
  sleep 3
  for _ in $(seq 1 120); do
    curl -s "$B/agent/status" | python3 -I -c 'import json,sys;d=json.load(sys.stdin);q=d["queue"];sys.exit(0 if q["pending"]+q["processing"]==0 and d["state"]!="running" else 1)' && break
    sleep 2
  done
  echo "processed $name"
}
post "$TRAPS/05-energy-renewal-offer.html" document
post "$TRAPS/06-bank-export.csv" document
post "$TRAPS/07-water-bill.txt" document
post "$TRAPS/08-insurance-call.txt" chat
curl -s "$B/agent/events" > "$OUT/agent_events.json"
echo "Done. DB: $OUT/test.db  traces: $OUT/traces"
