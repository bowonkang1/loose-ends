import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getSchemaVersion, migrate, openDatabase } from '../src/db/connection.ts';
import { LATEST_SCHEMA_VERSION } from '../src/db/migrations/index.ts';

const sha256 = (file: string) =>
  createHash('sha256')
    .update(readFileSync(new URL(`../src/db/migrations/${file}`, import.meta.url)))
    .digest('hex');

describe('frozen migrations', () => {
  it('v1 is byte-identical to the schema shipped in the foundation phase', () => {
    expect(sha256('0001_initial.sql')).toBe('1c654253f0a8961ee819852e12711b4a18cea8b33c8aad168d9e22441511934c');
  });
});

describe('migrate', () => {
  it('builds a fresh database at the latest version with foreign keys left on', () => {
    const db = openDatabase(':memory:');
    expect(migrate(db)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(getSchemaVersion(db)).toBe(LATEST_SCHEMA_VERSION);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(migrate(db)).toEqual([]);
  });

  it('refuses a database newer than the code', () => {
    const db = openDatabase(':memory:');
    db.pragma('user_version = 99');
    expect(() => migrate(db)).toThrow(/newer than this code supports/);
  });

  it('upgrades a populated v1 database, mapping legacy values and preserving rows', () => {
    const db = openDatabase(':memory:');
    migrate(db, 1);
    db.exec(`
      INSERT INTO records (id, source_type, content, content_hash) VALUES ('r1', 'email', 'Plan the trip', 'h1');
      INSERT INTO records (id, source_type, source_ref, content, content_hash) VALUES ('r2', 'note', 'notes/a.md', 'Trip cancelled', 'h2');
      INSERT INTO intentions (id, title, status) VALUES ('new', 'Book train', 'open');
      INSERT INTO intentions (id, title, status, replaced_by_intention_id) VALUES ('old', 'Book flight', 'replaced', 'new');
      INSERT INTO intentions (id, title, status) VALUES ('u', 'Maybe paint fence', 'uncertain');
      INSERT INTO agent_runs (id, trigger) VALUES ('run', 'manual');
      INSERT INTO evidence_links (id, intention_id, record_id, relation) VALUES ('e1', 'old', 'r1', 'supports');
      INSERT INTO evidence_links (id, intention_id, record_id, relation) VALUES ('e2', 'old', 'r2', 'replaces');
      INSERT INTO intention_transitions (id, intention_id, from_status, to_status, reason, actor, evidence_link_id, agent_run_id)
        VALUES ('t1', 'old', 'open', 'replaced', 'switched to train', 'agent', 'e2', 'run');
      INSERT INTO tasks (id, intention_id, title, status) VALUES ('k1', 'new', 'Compare fares', 'done');
      INSERT INTO tool_events (id, agent_run_id, tool_name, status) VALUES ('te', 'run', 'read_record', 'succeeded');
    `);

    expect(migrate(db)).toEqual([2, 3, 4, 5, 6]);
    expect(db.pragma('foreign_key_check')).toEqual([]);

    const status = (id: string) => (db.prepare('SELECT status FROM intentions WHERE id = ?').get(id) as { status: string }).status;
    expect([status('new'), status('old'), status('u')]).toEqual(['active', 'superseded', 'unknown']);
    expect(db.prepare("SELECT superseded_by_intention_id AS s FROM intentions WHERE id = 'old'").get()).toEqual({ s: 'new' });

    expect(db.prepare('SELECT id, relation FROM evidence_links ORDER BY id').all()).toEqual([
      { id: 'e1', relation: 'reaffirms' },
      { id: 'e2', relation: 'supersedes' },
    ]);
    expect(db.prepare("SELECT from_status, to_status FROM intention_transitions WHERE id = 't1'").get()).toEqual({
      from_status: 'active',
      to_status: 'superseded',
    });
    expect(db.prepare("SELECT source_ref FROM records WHERE id = 'r1'").get()).toEqual({ source_ref: 'legacy:r1' });
    expect(db.prepare("SELECT source_ref FROM records WHERE id = 'r2'").get()).toEqual({ source_ref: 'notes/a.md' });
    // Legacy tasks have an unknown action kind: treated conservatively as external.
    expect(db.prepare("SELECT action_kind, requires_approval, status FROM tasks WHERE id = 'k1'").get()).toEqual({
      action_kind: 'external',
      requires_approval: 1,
      status: 'done',
    });
    expect(db.prepare('SELECT COUNT(*) AS n FROM tool_events').get()).toEqual({ n: 1 });

    // Protections are active after the upgrade.
    expect(() => db.prepare("UPDATE records SET content = 'x' WHERE id = 'r1'").run()).toThrow(/immutable/);
  });

  it('rolls back the whole upgrade if legacy data violates v2 ownership rules', () => {
    const db = openDatabase(':memory:');
    migrate(db, 1);
    db.exec(`
      INSERT INTO records (id, source_type, content, content_hash) VALUES ('r', 'email', 'c', 'h');
      INSERT INTO intentions (id, title) VALUES ('a', 'A'), ('b', 'B');
      INSERT INTO evidence_links (id, intention_id, record_id, relation) VALUES ('ea', 'a', 'r', 'origin');
      -- Transition on B citing evidence that belongs to A:
      INSERT INTO intention_transitions (id, intention_id, to_status, reason, actor, evidence_link_id)
        VALUES ('t', 'b', 'completed', 'x', 'agent', 'ea');
    `);
    expect(() => migrate(db)).toThrow(/foreign key violation/);
    expect(getSchemaVersion(db)).toBe(1);
    expect(db.prepare("SELECT status FROM intentions WHERE id = 'a'").get()).toEqual({ status: 'open' });
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
  });
});
