-- v4: agent run history (provider mode, outcome, usage, per-record results)
-- and record references on tool events.
-- FROZEN once committed: never edit; add a new migration instead.

ALTER TABLE agent_runs ADD COLUMN provider_mode TEXT
  CHECK (provider_mode IS NULL OR provider_mode IN ('openai', 'mock'));
ALTER TABLE agent_runs ADD COLUMN outcome TEXT
  CHECK (outcome IS NULL OR outcome IN ('completed', 'partial', 'no_progress', 'cancelled', 'budget_exhausted',
                                        'timed_out', 'provider_error', 'claim_lost', 'internal_error'));
ALTER TABLE agent_runs ADD COLUMN record_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(record_ids_json));
ALTER TABLE agent_runs ADD COLUMN usage_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(usage_json));
ALTER TABLE agent_runs ADD COLUMN cost_usd_estimate REAL CHECK (cost_usd_estimate IS NULL OR cost_usd_estimate >= 0);

-- Which record a tool call was made for (tool events stay append-only).
ALTER TABLE tool_events ADD COLUMN record_id TEXT REFERENCES records(id);

-- One row per record handled in a run: its outcome, the model's concise
-- summary (not hidden reasoning) and the runtime's verification result.
CREATE TABLE agent_run_records (
  run_id            TEXT NOT NULL REFERENCES agent_runs(id),
  record_id         TEXT NOT NULL REFERENCES records(id),
  status            TEXT NOT NULL CHECK (status IN ('processed', 'failed', 'released')),
  reason            TEXT CHECK (reason IS NULL OR reason GLOB '[a-z]*'),
  summary           TEXT CHECK (summary IS NULL OR length(summary) <= 2000),
  turns             INTEGER NOT NULL DEFAULT 0 CHECK (turns >= 0),
  tool_calls        INTEGER NOT NULL DEFAULT 0 CHECK (tool_calls >= 0),
  verification_json TEXT CHECK (verification_json IS NULL OR json_valid(verification_json)),
  finished_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (run_id, record_id)
);
CREATE TRIGGER agent_run_records_no_update BEFORE UPDATE ON agent_run_records
BEGIN SELECT RAISE(ABORT, 'agent run records are append-only'); END;
CREATE TRIGGER agent_run_records_no_delete BEFORE DELETE ON agent_run_records
BEGIN SELECT RAISE(ABORT, 'agent run records are append-only'); END;
