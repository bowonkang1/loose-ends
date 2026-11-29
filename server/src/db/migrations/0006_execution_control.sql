-- v6: execution control, audit trail, user-reviewable proposals (Phase 5).
--   agent_control       single row: whether the agent may run (survives restarts)
--   agent_audit_events  append-only, content-free log of runtime and control events
--   change_proposals    consequential changes the agent may not apply itself, for the user to decide
-- FROZEN once committed: never edit; add a new migration instead.

CREATE TABLE agent_control (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  mode        TEXT NOT NULL CHECK (mode IN ('active', 'paused', 'stopped')),
  reason      TEXT,
  actor       TEXT NOT NULL CHECK (actor IN ('user', 'system')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO agent_control (id, mode, reason, actor) VALUES (1, 'active', NULL, 'system');

CREATE TABLE agent_audit_events (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  at            TEXT NOT NULL,
  type          TEXT NOT NULL,
  run_id        TEXT,
  record_id     TEXT,
  payload_json  TEXT NOT NULL
);
CREATE INDEX agent_audit_events_run ON agent_audit_events (run_id, seq);

CREATE TRIGGER agent_audit_events_no_update BEFORE UPDATE ON agent_audit_events
BEGIN SELECT RAISE(ABORT, 'agent_audit_events is append-only'); END;
CREATE TRIGGER agent_audit_events_no_delete BEFORE DELETE ON agent_audit_events
BEGIN SELECT RAISE(ABORT, 'agent_audit_events is append-only'); END;

CREATE TABLE change_proposals (
  id                     TEXT PRIMARY KEY,
  intention_id           TEXT NOT NULL REFERENCES intentions(id),
  agent_run_id           TEXT REFERENCES agent_runs(id),
  record_id              TEXT NOT NULL REFERENCES records(id),
  from_status            TEXT NOT NULL,
  to_status              TEXT NOT NULL CHECK (to_status IN ('completed', 'withdrawn', 'superseded')),
  relation               TEXT NOT NULL CHECK (relation IN ('completes', 'withdraws', 'supersedes')),
  excerpt                TEXT NOT NULL,
  rationale              TEXT NOT NULL,
  superseded_by          TEXT REFERENCES intentions(id),
  -- latest transition of the intention when proposed; a different one later means the proposal is stale
  based_on_transition_id TEXT REFERENCES intention_transitions(id),
  status                 TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'rejected', 'stale')),
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  decided_at             TEXT,
  decided_by             TEXT CHECK (decided_by IS NULL OR decided_by = 'user'),
  decision_note          TEXT,
  applied_transition_id  TEXT REFERENCES intention_transitions(id),
  CHECK ((to_status = 'superseded') = (superseded_by IS NOT NULL)),
  CHECK ((status = 'pending') = (decided_at IS NULL))
);
CREATE INDEX change_proposals_pending ON change_proposals (status, intention_id);

-- Only the decision may be recorded, once; what was proposed never changes.
CREATE TRIGGER change_proposals_decide_once BEFORE UPDATE ON change_proposals
WHEN OLD.status <> 'pending'
  OR NEW.id IS NOT OLD.id OR NEW.intention_id IS NOT OLD.intention_id OR NEW.record_id IS NOT OLD.record_id
  OR NEW.from_status IS NOT OLD.from_status OR NEW.to_status IS NOT OLD.to_status OR NEW.relation IS NOT OLD.relation
  OR NEW.excerpt IS NOT OLD.excerpt OR NEW.rationale IS NOT OLD.rationale OR NEW.superseded_by IS NOT OLD.superseded_by
  OR NEW.based_on_transition_id IS NOT OLD.based_on_transition_id OR NEW.agent_run_id IS NOT OLD.agent_run_id
  OR NEW.created_at IS NOT OLD.created_at
BEGIN SELECT RAISE(ABORT, 'a change proposal can only be decided once'); END;
CREATE TRIGGER change_proposals_no_delete BEFORE DELETE ON change_proposals
BEGIN SELECT RAISE(ABORT, 'change proposals are kept for the audit trail'); END;

-- Why a run stopped early, more precisely than its outcome (e.g. paused, emergency_stop, run_budget_reserve).
ALTER TABLE agent_runs ADD COLUMN stop_reason TEXT;
