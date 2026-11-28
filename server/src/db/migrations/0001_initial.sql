
  CREATE TABLE records (
    id            TEXT PRIMARY KEY,
    source_type   TEXT NOT NULL CHECK (source_type IN ('email', 'note', 'calendar', 'chat', 'document', 'other')),
    source_ref    TEXT,                      -- path, message-id, or other locator
    title         TEXT,
    content       TEXT NOT NULL,
    author        TEXT,
    occurred_at   TEXT,                      -- ISO-8601, when the record was written/sent
    ingested_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    content_hash  TEXT NOT NULL UNIQUE,      -- dedupe on re-ingestion
    is_synthetic  INTEGER NOT NULL DEFAULT 0 CHECK (is_synthetic IN (0, 1)),
    metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json))
  );

  CREATE TABLE intentions (
    id                      TEXT PRIMARY KEY,
    title                   TEXT NOT NULL,
    description             TEXT,
    status                  TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed', 'postponed', 'replaced', 'withdrawn', 'uncertain')),
    confidence              REAL NOT NULL DEFAULT 0.5 CHECK (confidence BETWEEN 0 AND 1),
    due_at                  TEXT,
    postponed_until         TEXT,
    replaced_by_intention_id TEXT REFERENCES intentions(id) ON DELETE SET NULL,
    last_evidence_at        TEXT,
    created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK (replaced_by_intention_id IS NULL OR replaced_by_intention_id <> id)
  );
  CREATE INDEX idx_intentions_status ON intentions(status);

  CREATE TABLE agent_runs (
    id          TEXT PRIMARY KEY,
    trigger     TEXT NOT NULL CHECK (trigger IN ('manual', 'file_watch', 'schedule', 'api')),
    status      TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'failed', 'aborted')),
    model       TEXT,
    started_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    finished_at TEXT,
    summary     TEXT,
    error       TEXT,
    trace_path  TEXT                         -- relative path under TRACE_DIR
  );

  CREATE TABLE evidence_links (
    id           TEXT PRIMARY KEY,
    intention_id TEXT NOT NULL REFERENCES intentions(id) ON DELETE CASCADE,
    record_id    TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
    relation     TEXT NOT NULL CHECK (relation IN ('origin', 'supports', 'completes', 'postpones', 'replaces', 'withdraws', 'contradicts', 'mentions')),
    excerpt      TEXT,                       -- quoted span that justifies the link
    confidence   REAL NOT NULL DEFAULT 0.5 CHECK (confidence BETWEEN 0 AND 1),
    agent_run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (intention_id, record_id, relation)
  );
  CREATE INDEX idx_evidence_links_record ON evidence_links(record_id);

  CREATE TABLE intention_transitions (
    id               TEXT PRIMARY KEY,
    intention_id     TEXT NOT NULL REFERENCES intentions(id) ON DELETE CASCADE,
    from_status      TEXT CHECK (from_status IS NULL OR from_status IN ('open', 'completed', 'postponed', 'replaced', 'withdrawn', 'uncertain')),
    to_status        TEXT NOT NULL CHECK (to_status IN ('open', 'completed', 'postponed', 'replaced', 'withdrawn', 'uncertain')),
    reason           TEXT NOT NULL,
    actor            TEXT NOT NULL CHECK (actor IN ('agent', 'user', 'system')),
    evidence_link_id TEXT REFERENCES evidence_links(id) ON DELETE SET NULL,
    agent_run_id     TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
  CREATE INDEX idx_transitions_intention ON intention_transitions(intention_id, created_at);

  CREATE TABLE tasks (
    id                TEXT PRIMARY KEY,
    intention_id      TEXT REFERENCES intentions(id) ON DELETE SET NULL,
    title             TEXT NOT NULL,
    detail            TEXT,
    status            TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'pending', 'in_progress', 'done', 'cancelled')),
    requires_approval INTEGER NOT NULL DEFAULT 1 CHECK (requires_approval IN (0, 1)),
    approved_at       TEXT,
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
  CREATE INDEX idx_tasks_intention ON tasks(intention_id);

  CREATE TABLE tool_events (
    id              TEXT PRIMARY KEY,
    agent_run_id    TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
    tool_name       TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('requested', 'denied', 'succeeded', 'failed')),
    input_json      TEXT CHECK (input_json IS NULL OR json_valid(input_json)),
    output_json     TEXT CHECK (output_json IS NULL OR json_valid(output_json)),
    safety_decision TEXT,                    -- why the safety layer allowed/denied the call
    duration_ms     INTEGER,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
  CREATE INDEX idx_tool_events_run ON tool_events(agent_run_id, created_at);
  