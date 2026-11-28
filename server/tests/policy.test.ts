import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/connection.ts';
import { evaluateToolCall } from '../src/safety/policy.ts';
import { applyIntentionChange, createIntention } from '../src/services/intentions.ts';
import { addRecord, freshDb } from './helpers.ts';

let db: Db;
let intentionId: string;
beforeEach(() => {
  db = freshDb();
  const rec = addRecord(db, 'I need to email the landlord about the lease.');
  intentionId = createIntention(db, {
    title: 'Email landlord about lease',
    actor: 'agent',
    reason: 'stated in note',
    origin: { recordId: rec, excerpt: 'email the landlord' },
  }).intentionId;
});
afterEach(() => db.close());

const taskRow = (id: string) => db.prepare('SELECT status, action_kind, requires_approval FROM tasks WHERE id = ?').get(id);

describe('tool policy', () => {
  it('allows local side effects and blocks external and irreversible ones', () => {
    for (const sideEffect of ['none', 'read_local', 'write_local'] as const) {
      expect(evaluateToolCall({ name: 't', sideEffect })).toEqual({ allowed: true });
    }
    for (const sideEffect of ['external', 'irreversible'] as const) {
      expect(evaluateToolCall({ name: 't', sideEffect })).toEqual({ allowed: false, reason: `${sideEffect} actions are blocked in this phase` });
    }
  });
});

describe('task actions', () => {
  const change = (tasks: Parameters<typeof applyIntentionChange>[1]['tasks']) =>
    applyIntentionChange(db, { intentionId, actor: 'agent', reason: 'r', expectedStatus: 'active', tasks });

  it('creates and completes local tasks without approval', () => {
    const [id] = change({ create: [{ title: 'Note lease end date' }] }).taskIds;
    expect(taskRow(id!)).toEqual({ status: 'proposed', action_kind: 'local', requires_approval: 0 });
    change({ update: [{ id: id!, status: 'done' }] });
    expect(taskRow(id!)).toMatchObject({ status: 'done' });
  });

  it.each(['external', 'irreversible'] as const)('stores %s tasks as proposals only and blocks executing them', (actionKind) => {
    const [id] = change({ create: [{ title: 'Send email to landlord', actionKind }] }).taskIds;
    expect(taskRow(id!)).toEqual({ status: 'proposed', action_kind: actionKind, requires_approval: 1 });

    for (const status of ['in_progress', 'done'] as const) {
      expect(() => change({ update: [{ id: id!, status }] })).toThrow(/blocked in this phase/);
      expect(() => db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run(status, id)).toThrow(/actions are blocked/);
    }
    expect(() => db.prepare("UPDATE tasks SET action_kind = 'local' WHERE id = ?").run(id)).toThrow(/cannot change/);
    change({ update: [{ id: id!, status: 'cancelled' }] });
    expect(taskRow(id!)).toMatchObject({ status: 'cancelled' });
  });
});
