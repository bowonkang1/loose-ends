-- v2: nine-status intention lifecycle, conditional intentions, record ingestion
-- identity, ownership constraints, and append-only/immutability protections.
--
-- Runs with foreign_keys OFF (SQLite cannot alter CHECK/FK clauses in place, so
-- tables are rebuilt). The runner executes PRAGMA foreign_key_check before commit.
-- FROZEN once committed: never edit; add a new migration instead.

-- ---------------------------------------------------------------------------
-- records: identity is (source, locator, time, content), not content alone.
-- ---------------------------------------------------------------------------
CREATE TABLE records_v2 (
  id            TEXT PRIMARY KEY,
  source_type   TEXT NOT NULL CHECK (source_type IN ('email', 'note', 'calendar', 'chat', 'document', 'other')),
  source_ref    TEXT NOT NULL CHECK (length(source_ref) > 0),  -- path, message-id, or other locator
  title         TEXT,
  content       TEXT NOT NULL,
  author        TEXT,
  occurred_at   TEXT,                                           -- ISO-8601, when written/sent
  ingested_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  content_hash  TEXT NOT NULL,
  reliability   TEXT NOT NULL DEFAULT 'unknown' CHECK (reliability IN ('high', 'medium', 'low', 'unknown')),
  is_synthetic  INTEGER NOT NULL DEFAULT 0 CHECK (is_synthetic IN (0, 1)),
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json))
);
INSERT INTO records_v2 (id, source_type, source_ref, title, content, author, occurred_at, ingested_at, content_hash, is_synthetic, metadata_json)
  SELECT id, source_type, COALESCE(source_ref, 'legacy:' || id), title, content, author, occurred_at, ingested_at, content_hash, is_synthetic, metadata_json
  FROM records ORDER BY rowid;
DROP TABLE records;
ALTER TABLE records_v2 RENAME TO records;
CREATE UNIQUE INDEX idx_records_identity ON records(source_type, source_ref, COALESCE(occurred_at, ''), content_hash);
CREATE INDEX idx_records_content_hash ON records(content_hash);

-- ---------------------------------------------------------------------------
-- intentions: nine statuses. Legacy mapping: open→active, replaced→superseded,
-- uncertain→unknown.
-- ---------------------------------------------------------------------------
CREATE TABLE intentions_v2 (
  id                         TEXT PRIMARY KEY,
  title                      TEXT NOT NULL,
  description                TEXT,
  status                     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'waiting', 'ready', 'completed', 'postponed', 'superseded', 'withdrawn', 'unknown', 'conflicted')),
  confidence                 REAL NOT NULL DEFAULT 0.5 CHECK (confidence BETWEEN 0 AND 1),
  due_at                     TEXT,
  postponed_until            TEXT,
  superseded_by_intention_id TEXT REFERENCES intentions(id),
  last_evidence_at           TEXT,
  created_at                 TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at                 TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (superseded_by_intention_id IS NULL OR superseded_by_intention_id <> id),
  CHECK (status <> 'superseded' OR superseded_by_intention_id IS NOT NULL)
);
INSERT INTO intentions_v2 (id, title, description, status, confidence, due_at, postponed_until, superseded_by_intention_id, last_evidence_at, created_at, updated_at)
  SELECT id, title, description,
         CASE status WHEN 'open' THEN 'active' WHEN 'replaced' THEN 'superseded' WHEN 'uncertain' THEN 'unknown' ELSE status END,
         confidence, due_at, postponed_until, replaced_by_intention_id, last_evidence_at, created_at, updated_at
  FROM intentions ORDER BY rowid;
DROP TABLE intentions;
ALTER TABLE intentions_v2 RENAME TO intentions;
CREATE INDEX idx_intentions_status ON intentions(status);

-- ---------------------------------------------------------------------------
-- intention_conditions (new): prerequisites, tracked separately from completion.
-- New conditions start 'unknown' — absence of evidence is not evidence of 'unmet'.
-- ---------------------------------------------------------------------------
CREATE TABLE intention_conditions (
  id           TEXT PRIMARY KEY,
  intention_id TEXT NOT NULL REFERENCES intentions(id),
  description  TEXT NOT NULL CHECK (length(trim(description)) > 0),
  status       TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('unknown', 'unmet', 'met', 'failed')),
  resolved_at  TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (intention_id, id)
);
CREATE INDEX idx_conditions_intention ON intention_conditions(intention_id);

-- ---------------------------------------------------------------------------
-- evidence_links: condition relations must cite a condition of the SAME intention
-- (composite FK). Legacy mapping: supports→reaffirms, replaces→supersedes.
-- ---------------------------------------------------------------------------
CREATE TABLE evidence_links_v2 (
  id           TEXT PRIMARY KEY,
  intention_id TEXT NOT NULL REFERENCES intentions(id),
  record_id    TEXT NOT NULL REFERENCES records(id),
  relation     TEXT NOT NULL CHECK (relation IN ('origin', 'reaffirms', 'completes', 'postpones', 'supersedes', 'withdraws', 'contradicts', 'mentions', 'condition_met', 'condition_unmet', 'condition_failed')),
  condition_id TEXT,
  excerpt      TEXT,
  confidence   REAL NOT NULL DEFAULT 0.5 CHECK (confidence BETWEEN 0 AND 1),
  agent_run_id TEXT REFERENCES agent_runs(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (intention_id, id),
  FOREIGN KEY (intention_id, condition_id) REFERENCES intention_conditions(intention_id, id),
  CHECK ((relation IN ('condition_met', 'condition_unmet', 'condition_failed')) = (condition_id IS NOT NULL))
);
INSERT INTO evidence_links_v2 (id, intention_id, record_id, relation, condition_id, excerpt, confidence, agent_run_id, created_at)
  SELECT id, intention_id, record_id,
         CASE relation WHEN 'supports' THEN 'reaffirms' WHEN 'replaces' THEN 'supersedes' ELSE relation END,
         NULL, excerpt, confidence, agent_run_id, created_at
  FROM evidence_links ORDER BY rowid;
DROP TABLE evidence_links;
ALTER TABLE evidence_links_v2 RENAME TO evidence_links;
CREATE INDEX idx_evidence_links_record ON evidence_links(record_id);
CREATE UNIQUE INDEX idx_evidence_links_identity ON evidence_links(intention_id, record_id, relation, COALESCE(condition_id, ''));

-- ---------------------------------------------------------------------------
-- intention_transitions: agent transitions must cite evidence of the SAME intention.
-- ---------------------------------------------------------------------------
CREATE TABLE intention_transitions_v2 (
  id               TEXT PRIMARY KEY,
  intention_id     TEXT NOT NULL REFERENCES intentions(id),
  from_status      TEXT CHECK (from_status IS NULL OR from_status IN ('active', 'waiting', 'ready', 'completed', 'postponed', 'superseded', 'withdrawn', 'unknown', 'conflicted')),
  to_status        TEXT NOT NULL CHECK (to_status IN ('active', 'waiting', 'ready', 'completed', 'postponed', 'superseded', 'withdrawn', 'unknown', 'conflicted')),
  reason           TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  actor            TEXT NOT NULL CHECK (actor IN ('agent', 'user', 'system')),
  evidence_link_id TEXT,
  agent_run_id     TEXT REFERENCES agent_runs(id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (intention_id, evidence_link_id) REFERENCES evidence_links(intention_id, id),
  CHECK (actor <> 'agent' OR evidence_link_id IS NOT NULL),
  CHECK (from_status IS NULL OR from_status <> to_status)
);
INSERT INTO intention_transitions_v2 (id, intention_id, from_status, to_status, reason, actor, evidence_link_id, agent_run_id, created_at)
  SELECT id, intention_id,
         CASE from_status WHEN 'open' THEN 'active' WHEN 'replaced' THEN 'superseded' WHEN 'uncertain' THEN 'unknown' ELSE from_status END,
         CASE to_status WHEN 'open' THEN 'active' WHEN 'replaced' THEN 'superseded' WHEN 'uncertain' THEN 'unknown' ELSE to_status END,
         reason, actor, evidence_link_id, agent_run_id, created_at
  FROM intention_transitions ORDER BY rowid;
DROP TABLE intention_transitions;
ALTER TABLE intention_transitions_v2 RENAME TO intention_transitions;
CREATE INDEX idx_transitions_intention ON intention_transitions(intention_id, created_at);

-- ---------------------------------------------------------------------------
-- tasks: action_kind separates safe local tasks from external/irreversible ones.
-- Legacy tasks have an unknown action kind, so they are conservatively 'external'.
-- ---------------------------------------------------------------------------
CREATE TABLE tasks_v2 (
  id                TEXT PRIMARY KEY,
  intention_id      TEXT REFERENCES intentions(id),
  title             TEXT NOT NULL,
  detail            TEXT,
  status            TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'pending', 'in_progress', 'done', 'cancelled')),
  action_kind       TEXT NOT NULL DEFAULT 'local' CHECK (action_kind IN ('local', 'external', 'irreversible')),
  requires_approval INTEGER NOT NULL DEFAULT 0 CHECK (requires_approval IN (0, 1)),
  approved_at       TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (action_kind = 'local' OR requires_approval = 1)
);
INSERT INTO tasks_v2 (id, intention_id, title, detail, status, action_kind, requires_approval, approved_at, created_at, updated_at)
  SELECT id, intention_id, title, detail, status, 'external', 1, approved_at, created_at, updated_at
  FROM tasks ORDER BY rowid;
DROP TABLE tasks;
ALTER TABLE tasks_v2 RENAME TO tasks;
CREATE INDEX idx_tasks_intention ON tasks(intention_id);

-- ---------------------------------------------------------------------------
-- Immutability and append-only protections.
-- ---------------------------------------------------------------------------
CREATE TRIGGER records_no_update BEFORE UPDATE ON records
BEGIN SELECT RAISE(ABORT, 'records are immutable'); END;
CREATE TRIGGER records_no_delete BEFORE DELETE ON records
BEGIN SELECT RAISE(ABORT, 'records are immutable'); END;

CREATE TRIGGER evidence_links_no_update BEFORE UPDATE ON evidence_links
BEGIN SELECT RAISE(ABORT, 'evidence links are append-only'); END;
CREATE TRIGGER evidence_links_no_delete BEFORE DELETE ON evidence_links
BEGIN SELECT RAISE(ABORT, 'evidence links are append-only'); END;

CREATE TRIGGER intention_transitions_no_update BEFORE UPDATE ON intention_transitions
BEGIN SELECT RAISE(ABORT, 'intention transitions are append-only'); END;
CREATE TRIGGER intention_transitions_no_delete BEFORE DELETE ON intention_transitions
BEGIN SELECT RAISE(ABORT, 'intention transitions are append-only'); END;

CREATE TRIGGER tool_events_no_update BEFORE UPDATE ON tool_events
BEGIN SELECT RAISE(ABORT, 'tool events are append-only'); END;
CREATE TRIGGER tool_events_no_delete BEFORE DELETE ON tool_events
BEGIN SELECT RAISE(ABORT, 'tool events are append-only'); END;

CREATE TRIGGER intentions_no_delete BEFORE DELETE ON intentions
BEGIN SELECT RAISE(ABORT, 'intentions cannot be deleted; record a withdrawn transition instead'); END;
CREATE TRIGGER intention_conditions_no_delete BEFORE DELETE ON intention_conditions
BEGIN SELECT RAISE(ABORT, 'intention conditions cannot be deleted'); END;
CREATE TRIGGER tasks_no_delete BEFORE DELETE ON tasks
BEGIN SELECT RAISE(ABORT, 'tasks cannot be deleted; cancel them instead'); END;
CREATE TRIGGER agent_runs_no_delete BEFORE DELETE ON agent_runs
BEGIN SELECT RAISE(ABORT, 'agent runs cannot be deleted'); END;

CREATE TRIGGER intention_conditions_identity_immutable BEFORE UPDATE ON intention_conditions
WHEN NEW.id IS NOT OLD.id OR NEW.intention_id IS NOT OLD.intention_id OR NEW.description IS NOT OLD.description
BEGIN SELECT RAISE(ABORT, 'only condition status may change'); END;

-- ---------------------------------------------------------------------------
-- Lifecycle consistency: status changes only via a matching transition row.
-- ---------------------------------------------------------------------------
CREATE TRIGGER intention_transitions_from_matches BEFORE INSERT ON intention_transitions
WHEN (NEW.from_status IS NULL AND (
        EXISTS (SELECT 1 FROM intention_transitions WHERE intention_id = NEW.intention_id)
        OR NEW.to_status IS NOT (SELECT status FROM intentions WHERE id = NEW.intention_id)))
  OR (NEW.from_status IS NOT NULL AND NEW.from_status IS NOT (SELECT status FROM intentions WHERE id = NEW.intention_id))
BEGIN SELECT RAISE(ABORT, 'transition from_status does not match current intention status'); END;

CREATE TRIGGER intentions_status_requires_transition BEFORE UPDATE OF status ON intentions
WHEN NEW.status IS NOT OLD.status
  AND NEW.status IS NOT (SELECT to_status FROM intention_transitions WHERE intention_id = NEW.id ORDER BY rowid DESC LIMIT 1)
BEGIN SELECT RAISE(ABORT, 'intention status may only change through a recorded transition'); END;

-- ---------------------------------------------------------------------------
-- Safety: external and irreversible tasks cannot be executed in this phase.
-- ---------------------------------------------------------------------------
CREATE TRIGGER tasks_action_kind_immutable BEFORE UPDATE OF action_kind ON tasks
WHEN NEW.action_kind IS NOT OLD.action_kind
BEGIN SELECT RAISE(ABORT, 'task action_kind cannot change'); END;
CREATE TRIGGER tasks_block_non_local_insert BEFORE INSERT ON tasks
WHEN NEW.action_kind <> 'local' AND NEW.status IN ('in_progress', 'done')
BEGIN SELECT RAISE(ABORT, 'external and irreversible actions are blocked'); END;
CREATE TRIGGER tasks_block_non_local_update BEFORE UPDATE OF status ON tasks
WHEN NEW.action_kind <> 'local' AND NEW.status IN ('in_progress', 'done')
BEGIN SELECT RAISE(ABORT, 'external and irreversible actions are blocked'); END;
