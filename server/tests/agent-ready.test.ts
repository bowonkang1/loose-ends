import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SYSTEM_PROMPT } from '../src/agent/prompt.ts';
import type { Db } from '../src/db/connection.ts';
import { createIntention } from '../src/services/intentions.ts';
import { ingestRecord } from '../src/services/records.ts';
import { call, conversation, intentions, makeAgent, toolEvents } from './support/agent-harness.ts';
import { count, freshDb } from './helpers.ts';

/*
 * Phase 4.7: the ready → next-action contract. The model proposes (scripted here);
 * the backend validates and executes atomically. These tests cover the runtime
 * contract, not the quality of real model judgment.
 */

let db: Db;
beforeEach(() => {
  db = freshDb();
});
afterEach(() => db.close());

let n = 0;
const rec = (content: string, reliability: 'high' | 'medium' | 'low' | 'unknown' = 'high') =>
  ingestRecord(db, { sourceType: 'note', sourceRef: `r:${++n}`, content, occurredAt: new Date(Date.UTC(2026, 4, 10, 9) + n * 60_000).toISOString(), reliability }).id;

function conditional() {
  const origin = rec('Once the permit is approved, I will order the new fence panels.');
  db.prepare("UPDATE record_queue SET status = 'processed', processed_at = '2026-01-01T00:00:00.000Z' WHERE record_id = ?").run(origin);
  const created = createIntention(db, {
    title: 'Order the new fence panels', actor: 'user', reason: 'seed',
    origin: { recordId: origin, excerpt: 'I will order the new fence panels' }, conditions: ['the permit is approved'],
  });
  return { ...created, origin };
}
const status = (id: string) => (db.prepare('SELECT status FROM intentions WHERE id = ?').get(id) as { status: string }).status;
const tasks = () => db.prepare('SELECT title, purpose, status, detail FROM tasks ORDER BY rowid').all() as { title: string; purpose: string; status: string; detail: string }[];

/** Run one conversation whose first turn is `calls(focusId)`; returns the update_intention outputs. */
async function once(calls: (focusId: string) => ReturnType<typeof call>[]) {
  const { runtime } = makeAgent(db, conversation((v) => (v.turn === 1 ? calls(v.focusId) : 'done')));
  const run = await runtime.runOnce('manual');
  const outs = (db.prepare("SELECT output_json FROM tool_events WHERE agent_run_id = ? AND tool_name = 'update_intention' ORDER BY rowid").all(run!.runId) as { output_json: string | null }[]).map(
    (r) => (r.output_json ? JSON.parse(r.output_json) : null),
  );
  return { run: run!, outs };
}

const ready = (intentionId: string, conditionId: string, focusId: string, transition: Record<string, unknown>) =>
  call('update_intention', {
    intentionId, expectedStatus: 'waiting', reason: 'permit approved',
    evidence: [{ recordId: focusId, relation: 'condition_met', statedAs: 'reported_fact', excerpt: 'permit has been approved', conditionId }],
    transition: { toStatus: 'ready', basedOnEvidenceIndex: 0, ...transition },
  });

describe('ready with a supported next action', () => {
  it('creates the local follow-up task atomically with the transition', async () => {
    const { intentionId, conditionIds, origin } = conditional();
    rec('City notice: your fence permit has been approved.', 'medium');
    const { run, outs } = await once((focus) => [
      ready(intentionId, conditionIds[0]!, focus, { nextAction: { title: 'Order the fence panels', supportRecordId: origin, supportExcerpt: 'I will order the new fence panels' } }),
    ]);
    expect(outs[0]).toMatchObject({ status: 'ready', nextActionTask: 'created', taskId: expect.stringMatching(/^tsk_/) });
    expect(tasks()).toEqual([{ title: 'Order the fence panels', purpose: 'next_step', status: 'proposed', detail: 'Supported by: "I will order the new fence panels"' }]);
    // One transaction: the transition row and the task share the change.
    expect(db.prepare("SELECT COUNT(*) AS n FROM intention_transitions WHERE intention_id = ? AND to_status = 'ready'").get(intentionId)).toEqual({ n: 1 });
    expect(run.records[0]).toMatchObject({ status: 'processed', verification: { ok: true } });
    expect(db.prepare("SELECT action_kind FROM tasks").get()).toEqual({ action_kind: 'local' });
  });

  it('does not duplicate an existing open next-step task', async () => {
    const { intentionId, conditionIds, origin } = conditional();
    db.prepare("INSERT INTO tasks (id, intention_id, title, purpose) VALUES ('tsk_existing', ?, 'Order the panels', 'next_step')").run(intentionId);
    rec('City notice: your fence permit has been approved.', 'medium');
    // (An open next_step task on a waiting intention is itself inconsistent; it is inserted only to exercise dedupe.)
    const { outs } = await once((focus) => [
      ready(intentionId, conditionIds[0]!, focus, { nextAction: { title: 'Order the fence panels', supportRecordId: origin, supportExcerpt: 'I will order the new fence panels' } }),
    ]);
    expect(outs[0]).toMatchObject({ status: 'ready', nextActionTask: 'existing', taskId: null });
    expect(count(db, 'tasks')).toBe(1);
  });
});

describe('ready without a supported next action', () => {
  it('stays ready with no task and records the decision', async () => {
    const { intentionId, conditionIds } = conditional();
    rec('City notice: your fence permit has been approved.', 'medium');
    const { run, outs } = await once((focus) => [ready(intentionId, conditionIds[0]!, focus, { noNextActionReason: 'the records do not say what to do first' })]);
    expect(outs[0]).toMatchObject({ status: 'ready', nextActionTask: 'none', taskId: null });
    expect(count(db, 'tasks')).toBe(0);
    const reason = (db.prepare("SELECT reason FROM intention_transitions WHERE to_status = 'ready'").get() as { reason: string }).reason;
    expect(reason).toContain('[no concrete next action: the records do not say what to do first]');
    expect(run.records[0]).toMatchObject({ status: 'processed', verification: { ok: true } });
  });

  it('refuses a ready transition that makes no next-action decision, changing nothing', async () => {
    const { intentionId, conditionIds } = conditional();
    rec('City notice: your fence permit has been approved.', 'medium');
    const { run } = await once((focus) => [ready(intentionId, conditionIds[0]!, focus, {})]);
    expect(toolEvents(db, run.runId)).toMatchObject([{ tool: 'update_intention', status: 'failed' }]);
    expect(status(intentionId)).toBe('waiting');
    expect(db.prepare('SELECT status FROM intention_conditions').get()).toEqual({ status: 'unknown' });
  });
});

describe('insufficiently supported next actions are refused atomically', () => {
  it.each([
    ['an excerpt that is not in the support record', (o: string) => ({ supportRecordId: o, supportExcerpt: 'I will build a treehouse' }), 'excerpt_not_found'],
    ['a support record not linked to the intention', () => ({ supportRecordId: '__unlinked__', supportExcerpt: 'order panels from the yard' }), 'evidence_not_linked'],
    ['a low-reliability support record', () => ({ supportRecordId: '__low__', supportExcerpt: 'order the panels today' }), 'low_reliability_source'],
  ])('%s', async (_label, support, code) => {
    const { intentionId, conditionIds, origin } = conditional();
    const unlinked = rec('Neighbor says: you could order panels from the yard on Elm St.');
    const low = rec('Promo: order the panels today and save!', 'low');
    rec('City notice: your fence permit has been approved.', 'medium');
    const s = support(origin);
    const supportRecordId = s.supportRecordId === '__unlinked__' ? unlinked : s.supportRecordId === '__low__' ? low : s.supportRecordId;
    // Only the approval notice is processed; the other records are already handled.
    for (const r of [unlinked, low]) db.prepare("UPDATE record_queue SET status = 'processed', processed_at = '2026-01-01T00:00:00.000Z' WHERE record_id = ?").run(r);
    const { outs } = await once((focus) => [ready(intentionId, conditionIds[0]!, focus, { nextAction: { title: 'Order the fence panels', ...s, supportRecordId } })]);
    expect(outs[0]).toEqual({ error: code });
    expect(status(intentionId)).toBe('waiting');
    expect(count(db, 'tasks')).toBe(0);
    expect(db.prepare("SELECT COUNT(*) AS n FROM evidence_links WHERE relation = 'condition_met'").get()).toEqual({ n: 0 });
  });

  it('still requires every prerequisite to be met', async () => {
    const origin = rec('Once the permit is approved and the HOA signs off, I will order the new fence panels.');
    db.prepare("UPDATE record_queue SET status = 'processed', processed_at = '2026-01-01T00:00:00.000Z' WHERE record_id = ?").run(origin);
    const { intentionId, conditionIds } = createIntention(db, {
      title: 'Order the new fence panels', actor: 'user', reason: 'seed',
      origin: { recordId: origin, excerpt: 'I will order the new fence panels' }, conditions: ['the permit is approved', 'the HOA signs off'],
    });
    rec('City notice: your fence permit has been approved.', 'medium');
    const { outs } = await once((focus) => [
      ready(intentionId, conditionIds[0]!, focus, { nextAction: { title: 'Order the panels', supportRecordId: origin, supportExcerpt: 'I will order the new fence panels' } }),
    ]);
    expect(outs[0]).toEqual({ error: 'conditions_mismatch' });
    expect(status(intentionId)).toBe('waiting');
    expect(count(db, 'tasks')).toBe(0);
  });

  it('refuses the ready write after cancellation', async () => {
    const { intentionId, conditionIds, origin } = conditional();
    rec('City notice: your fence permit has been approved.', 'medium');
    let runtimeRef: { cancel(): boolean } | null = null;
    const agent = makeAgent(
      db,
      conversation((v) => {
        runtimeRef!.cancel();
        return [ready(intentionId, conditionIds[0]!, v.focusId, { nextAction: { title: 'Order', supportRecordId: origin, supportExcerpt: 'I will order the new fence panels' } })];
      }),
    );
    runtimeRef = agent.runtime;
    const run = await agent.runtime.runOnce('manual');
    expect(run).toMatchObject({ outcome: 'cancelled' });
    expect(status(intentionId)).toBe('waiting');
    expect(count(db, 'tasks')).toBe(0);
  });

  it('fails verification if a ready transition bypasses the contract', async () => {
    const { intentionId, conditionIds } = conditional();
    rec('City notice: your fence permit has been approved.', 'medium');
    const { runtime } = makeAgent(
      db,
      conversation((v) => {
        if (v.turn === 1) return [call('read_record', { recordId: v.focusId })];
        // Written outside the gateway, inside this run: a ready transition with no next-action decision.
        const runId = (db.prepare("SELECT id FROM agent_runs WHERE status = 'running'").get() as { id: string }).id;
        db.prepare("UPDATE intention_conditions SET status = 'met' WHERE id = ?").run(conditionIds[0]);
        const ev = 'evl_bypass';
        db.prepare("INSERT INTO evidence_links (id, intention_id, record_id, relation, condition_id, excerpt, agent_run_id) VALUES (?, ?, ?, 'condition_met', ?, 'permit has been approved', ?)").run(ev, intentionId, v.focusId, conditionIds[0], runId);
        db.prepare("INSERT INTO intention_transitions (id, intention_id, from_status, to_status, reason, actor, evidence_link_id, agent_run_id) VALUES ('trn_bypass', ?, 'waiting', 'ready', 'r', 'agent', ?, ?)").run(intentionId, ev, runId);
        db.prepare("UPDATE intentions SET status = 'ready' WHERE id = ?").run(intentionId);
        return 'done';
      }),
    );
    const run = await runtime.runOnce('manual');
    expect(run!.records[0]).toMatchObject({ status: 'failed', reason: 'verification_failed' });
    expect(JSON.stringify(run!.records[0]!.verification)).toContain('ready_next_action');
  });
});

describe('precision rules (prompt contract; real-model judgment is measured separately)', () => {
  it('states the generic rules for wishes, chores, deferrals, suggestions and multiple intentions', () => {
    expect(SYSTEM_PROMPT).toMatch(/Wishes and aspirations, however warmly phrased/);
    expect(SYSTEM_PROMPT).toMatch(/Short-lived everyday chores/);
    expect(SYSTEM_PROMPT).toMatch(/promise to someone, carries a deadline with consequences, or something else depends on it/);
    expect(SYSTEM_PROMPT).toMatch(/Never create a new intention whose content is not doing, or waiting to do, something/);
    expect(SYSTEM_PROMPT).toMatch(/casual suggestions in conversation/);
    expect(SYSTEM_PROMPT).toMatch(/create one intention per distinct plan/);
    expect(SYSTEM_PROMPT).toMatch(/Never invent an action the records do not support/);
    expect(SYSTEM_PROMPT).toMatch(/call propose_change so the user can decide/);
    expect(SYSTEM_PROMPT).toMatch(/Do not stop at mentions when the record states a closure/);
  });

  it('a deferral updates the existing intention instead of creating a new one', async () => {
    const origin = rec('I need to clean out the gutters this month.');
    db.prepare("UPDATE record_queue SET status = 'processed', processed_at = '2026-01-01T00:00:00.000Z' WHERE record_id = ?").run(origin);
    const { intentionId } = createIntention(db, { title: 'Clean out the gutters', actor: 'user', reason: 'seed', origin: { recordId: origin, excerpt: 'clean out the gutters' } });
    rec('Not doing the gutters until spring, too icy.');
    const { outs } = await once((focus) => [
      call('search_intentions', { query: 'gutters' }),
      call('update_intention', { intentionId, expectedStatus: 'active', reason: 'deferred', evidence: [{ recordId: focus, relation: 'postpones', excerpt: 'Not doing the gutters until spring' }], transition: { toStatus: 'postponed', basedOnEvidenceIndex: 0 } }),
    ]);
    expect(outs[0].status).toBe('postponed');
    expect(intentions(db)).toEqual([{ id: intentionId, title: 'Clean out the gutters', status: 'postponed' }]);
  });
});
