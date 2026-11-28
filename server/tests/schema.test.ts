import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ACTION_KINDS,
  CONDITION_STATUSES,
  EVIDENCE_RELATIONS,
  INTENTION_STATUSES,
  SOURCE_RELIABILITIES,
} from '../src/agent/intention-states.ts';
import type { Db } from '../src/db/connection.ts';
import { addRecord, freshDb } from './helpers.ts';

let db: Db;
beforeEach(() => {
  db = freshDb();
});
afterEach(() => db.close());

describe('schema matches code vocabulary', () => {
  it('accepts every intention status and rejects legacy v1 values', () => {
    const insert = db.prepare("INSERT INTO intentions (id, title, status, superseded_by_intention_id) VALUES (?, 't', ?, ?)");
    db.prepare("INSERT INTO intentions (id, title) VALUES ('target', 't')").run();
    for (const s of INTENTION_STATUSES) {
      expect(() => insert.run(`i-${s}`, s, s === 'superseded' ? 'target' : null)).not.toThrow();
    }
    for (const legacy of ['open', 'replaced', 'uncertain']) {
      expect(() => insert.run(`x-${legacy}`, legacy, null)).toThrow(/CHECK/);
    }
  });

  it('accepts every evidence relation, condition status, reliability and action kind', () => {
    const rec = addRecord(db, 'content');
    db.prepare("INSERT INTO intentions (id, title) VALUES ('i', 't')").run();
    for (const cs of CONDITION_STATUSES) {
      db.prepare("INSERT INTO intention_conditions (id, intention_id, description, status) VALUES (?, 'i', 'c', ?)").run(`c-${cs}`, cs);
    }
    for (const r of EVIDENCE_RELATIONS) {
      const conditionId = r.startsWith('condition_') ? 'c-unknown' : null;
      db.prepare('INSERT INTO evidence_links (id, intention_id, record_id, relation, condition_id) VALUES (?, ?, ?, ?, ?)').run(
        `e-${r}`, 'i', rec, r, conditionId,
      );
    }
    for (const rel of SOURCE_RELIABILITIES) {
      expect(() =>
        db.prepare("INSERT INTO records (id, source_type, source_ref, content, content_hash, reliability) VALUES (?, 'note', ?, 'c', 'h', ?)").run(`r-${rel}`, `ref-${rel}`, rel),
      ).not.toThrow();
    }
    for (const k of ACTION_KINDS) {
      expect(() =>
        db.prepare('INSERT INTO tasks (id, title, action_kind, requires_approval) VALUES (?, ?, ?, 1)').run(`k-${k}`, 't', k),
      ).not.toThrow();
    }
  });

  it('requires a pointer for superseded and requires approval for non-local tasks', () => {
    expect(() => db.prepare("INSERT INTO intentions (id, title, status) VALUES ('s', 't', 'superseded')").run()).toThrow(/CHECK/);
    expect(() =>
      db.prepare("INSERT INTO tasks (id, title, action_kind, requires_approval) VALUES ('k', 't', 'external', 0)").run(),
    ).toThrow(/CHECK/);
  });

  it('requires condition relations to cite a condition, and only those relations', () => {
    const rec = addRecord(db, 'content');
    db.prepare("INSERT INTO intentions (id, title) VALUES ('i', 't')").run();
    db.prepare("INSERT INTO intention_conditions (id, intention_id, description) VALUES ('c', 'i', 'd')").run();
    const ins = db.prepare('INSERT INTO evidence_links (id, intention_id, record_id, relation, condition_id) VALUES (?, ?, ?, ?, ?)');
    expect(() => ins.run('e1', 'i', rec, 'condition_met', null)).toThrow(/CHECK/);
    expect(() => ins.run('e2', 'i', rec, 'completes', 'c')).toThrow(/CHECK/);
  });
});

describe('evidence belongs to the correct intention (database level)', () => {
  beforeEach(() => {
    const rec = addRecord(db, 'content');
    db.exec(`
      INSERT INTO intentions (id, title) VALUES ('a', 'A'), ('b', 'B');
      INSERT INTO intention_conditions (id, intention_id, description) VALUES ('ca', 'a', 'cond of A');
      INSERT INTO evidence_links (id, intention_id, record_id, relation) VALUES ('ea', 'a', '${rec}', 'origin');
    `);
  });

  it('rejects evidence for B that cites a condition of A', () => {
    const rec = (db.prepare('SELECT id FROM records LIMIT 1').get() as { id: string }).id;
    expect(() =>
      db.prepare("INSERT INTO evidence_links (id, intention_id, record_id, relation, condition_id) VALUES ('x', 'b', ?, 'condition_met', 'ca')").run(rec),
    ).toThrow(/FOREIGN KEY/);
  });

  it('rejects a transition on B that cites evidence of A', () => {
    expect(() =>
      db.prepare(
        "INSERT INTO intention_transitions (id, intention_id, to_status, reason, actor, evidence_link_id) VALUES ('t', 'b', 'active', 'r', 'agent', 'ea')",
      ).run(),
    ).toThrow(/FOREIGN KEY/);
  });

  it('rejects an agent transition without evidence', () => {
    expect(() =>
      db.prepare("INSERT INTO intention_transitions (id, intention_id, to_status, reason, actor) VALUES ('t', 'a', 'active', 'r', 'agent')").run(),
    ).toThrow(/CHECK/);
  });
});

describe('immutability and append-only history', () => {
  let rec: string;
  beforeEach(() => {
    rec = addRecord(db, 'original content');
    db.exec(`
      INSERT INTO intentions (id, title) VALUES ('i', 't');
      INSERT INTO intention_conditions (id, intention_id, description) VALUES ('c', 'i', 'd');
      INSERT INTO evidence_links (id, intention_id, record_id, relation) VALUES ('e', 'i', '${rec}', 'origin');
      INSERT INTO intention_transitions (id, intention_id, to_status, reason, actor, evidence_link_id) VALUES ('t', 'i', 'active', 'r', 'agent', 'e');
      INSERT INTO tasks (id, intention_id, title) VALUES ('k', 'i', 't');
      INSERT INTO agent_runs (id, trigger) VALUES ('run', 'manual');
      INSERT INTO tool_events (id, agent_run_id, tool_name, status) VALUES ('te', 'run', 'x', 'succeeded');
    `);
  });

  it.each([
    ['UPDATE records SET content = ? WHERE id = ?', /records are immutable/],
    ['DELETE FROM records WHERE id = ? AND ? IS NOT NULL', /records are immutable/],
  ])('original records: %s', (sql, err) => {
    const params = sql.startsWith('UPDATE') ? ['edited', rec] : [rec, 1];
    expect(() => db.prepare(sql).run(...params)).toThrow(err);
    expect(db.prepare('SELECT content FROM records WHERE id = ?').get(rec)).toEqual({ content: 'original content' });
  });

  it.each([
    ["UPDATE intention_transitions SET reason = 'x'", /append-only/],
    ['DELETE FROM intention_transitions', /append-only/],
    ["UPDATE evidence_links SET excerpt = 'x'", /append-only/],
    ['DELETE FROM evidence_links', /append-only/],
    ["UPDATE tool_events SET status = 'failed'", /append-only/],
    ['DELETE FROM tool_events', /append-only/],
    ['DELETE FROM intentions', /cannot be deleted/],
    ['DELETE FROM intention_conditions', /cannot be deleted/],
    ["UPDATE intention_conditions SET description = 'x'", /only condition status may change/],
    ['DELETE FROM tasks', /cannot be deleted/],
    ['DELETE FROM agent_runs', /cannot be deleted/],
  ])('%s is rejected', (sql, err) => {
    expect(() => db.prepare(sql).run()).toThrow(err);
  });

  it('rejects a status change that bypasses the transition history', () => {
    expect(() => db.prepare("UPDATE intentions SET status = 'completed' WHERE id = 'i'").run()).toThrow(
      /only change through a recorded transition/,
    );
  });

  it('rejects a transition whose from_status does not match the current status', () => {
    expect(() =>
      db.prepare(
        "INSERT INTO intention_transitions (id, intention_id, from_status, to_status, reason, actor) VALUES ('t2', 'i', 'waiting', 'ready', 'r', 'user')",
      ).run(),
    ).toThrow(/does not match current intention status/);
  });
});
