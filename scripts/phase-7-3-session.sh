#!/usr/bin/env bash
# Isolated Phase 7.3 product session.
# Does not modify .env or server/data/loose-ends.db.
# Does not enable paid model calls unless PHASE_73_ENABLE_AGENT=1.

set -euo pipefail
cd "$(dirname "$0")/.."

export DATABASE_PATH="${DATABASE_PATH:-server/data/phase-7-3-session.db}"
export TRACE_DIR="${TRACE_DIR:-traces/private/phase-7-3}"
export INBOX_WATCH="${INBOX_WATCH:-false}"
export AGENT_PROVIDER="${AGENT_PROVIDER:-openai}"
export OPENAI_MODEL="${OPENAI_MODEL:-gpt-5.4-mini}"
export AGENT_REASONING_EFFORT="${AGENT_REASONING_EFFORT:-none}"
export AGENT_TOTAL_BUDGET_USD="${AGENT_TOTAL_BUDGET_USD:-2.50}"
export AGENT_MAX_COST_USD="${AGENT_MAX_COST_USD:-0.50}"
export AGENT_BUDGET_PRIOR_SPEND_USD="${AGENT_BUDGET_PRIOR_SPEND_USD:-0}"
export DEMO_DATASET="${DEMO_DATASET:-noa-lindqvist}"

if [[ "${PHASE_73_ENABLE_AGENT:-}" == "1" ]]; then
  export AGENT_ENABLED=true
  echo "[phase-7-3] AGENT_ENABLED=true  provider=openai  model=${OPENAI_MODEL}  totalBudget=\$${AGENT_TOTAL_BUDGET_USD}"
  echo "[phase-7-3] Mock is not used. Stop the process if the log says provider=mock."
else
  export AGENT_ENABLED=false
  echo "[phase-7-3] Agent is OFF. After budget approval, restart with PHASE_73_ENABLE_AGENT=1"
fi

echo "[phase-7-3] database=${DATABASE_PATH}  (development DB is not this file)"
exec npm run dev
