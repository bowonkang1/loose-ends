-- v3: trusted provenance per source adapter, persistent processing queue,
-- inbox file results, and demo batch progress.
-- FROZEN once committed: never edit; add a new migration instead.

-- ---------------------------------------------------------------------------
-- records: which adapter stored the record, and what that adapter asserts.
-- `metadata_json` stays caller-supplied and untrusted. `provenance_json` is
-- written only by a source adapter. Existing rows predate adapters ('legacy').
-- ALTER TABLE ADD COLUMN does not fire the records_no_update trigger.
-- ---------------------------------------------------------------------------
ALTER TABLE records ADD COLUMN source_adapter TEXT NOT NULL DEFAULT 'legacy'
  CHECK (source_adapter IN ('legacy', 'internal', 'synthetic', 'inbox', 'api'));
ALTER TABLE records ADD COLUMN provenance_json TEXT
  CHECK (provenance_json IS NULL OR json_valid(provenance_json));

-- Identity now includes the adapter: an untrusted copy (inbox/API) can never
-- pre-empt, or be merged into, a record delivered by a trusted adapter.
DROP INDEX idx_records_identity;
CREATE UNIQUE INDEX idx_records_identity
  ON records(source_adapter, source_type, source_ref, COALESCE(occurred_at, ''), content_hash);

-- ---------------------------------------------------------------------------
-- record_queue: one entry per stored record, waiting for the agent.
-- Only the agent's completion call moves an entry to 'processed'.
-- Timestamps are ISO-8601 UTC with milliseconds (uniform, so they sort as text).
-- ---------------------------------------------------------------------------
CREATE TABLE record_queue (
  seq              INTEGER PRIMARY KEY AUTOINCREMENT,
  record_id        TEXT NOT NULL UNIQUE REFERENCES records(id),
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'processed', 'failed')),
  attempts         INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  claim_id         TEXT,
  claimed_by       TEXT,
  lease_expires_at TEXT,
  last_error       TEXT CHECK (last_error IS NULL OR last_error GLOB '[a-z]*'),
  agent_run_id     TEXT REFERENCES agent_runs(id),
  enqueued_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  processed_at     TEXT,
  CHECK ((status = 'processing') = (claim_id IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CHECK ((status = 'processed') = (processed_at IS NOT NULL))
);
CREATE INDEX idx_record_queue_status ON record_queue(status, seq);
CREATE INDEX idx_record_queue_claim ON record_queue(claim_id);

-- Records stored before the queue existed have never been seen by an agent.
INSERT INTO record_queue (record_id, enqueued_at)
  SELECT id, ingested_at FROM records ORDER BY rowid;

CREATE TRIGGER record_queue_no_delete BEFORE DELETE ON record_queue
BEGIN SELECT RAISE(ABORT, 'queue entries cannot be deleted'); END;
CREATE TRIGGER record_queue_record_immutable BEFORE UPDATE OF record_id ON record_queue
WHEN NEW.record_id IS NOT OLD.record_id
BEGIN SELECT RAISE(ABORT, 'queue entry record_id cannot change'); END;

-- ---------------------------------------------------------------------------
-- inbox_files: outcome of each distinct inbox file version (path + content hash).
-- Stores no file content. Makes repeated filesystem events idempotent.
-- ---------------------------------------------------------------------------
CREATE TABLE inbox_files (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  file_name        TEXT NOT NULL,
  sha256           TEXT NOT NULL CHECK (length(sha256) = 64),
  size_bytes       INTEGER NOT NULL CHECK (size_bytes >= 0),
  status           TEXT NOT NULL CHECK (status IN ('ingested', 'rejected')),
  error_code       TEXT CHECK (error_code IS NULL OR error_code GLOB '[a-z]*'),
  records_total    INTEGER NOT NULL DEFAULT 0,
  records_created  INTEGER NOT NULL DEFAULT 0,
  processed_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (file_name, sha256),
  CHECK ((status = 'rejected') = (error_code IS NOT NULL))
);

-- ---------------------------------------------------------------------------
-- demo_progress: next synthetic batch to deliver, per dataset.
-- ---------------------------------------------------------------------------
CREATE TABLE demo_progress (
  dataset          TEXT PRIMARY KEY,
  next_batch_index INTEGER NOT NULL DEFAULT 0 CHECK (next_batch_index >= 0),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
