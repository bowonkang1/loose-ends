import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/connection.ts';
import { applyIntentionChange, createIntention } from '../src/services/intentions.ts';
import { ingestRecord } from '../src/services/records.ts';
import { call, conversation, intentions, makeAgent, openTasks } from './support/agent-harness.ts';
import { freshDb } from './helpers.ts';

/*
 * Phase 5.6: semantic safety refinements. Scripted models, generic records.
 * These tests check DETERMINISTIC ENFORCEMENT of structural rules (what the
 * code refuses or allows) and that the tool CONTRACT exposes the needed
 * fields. They do not show that a real model interprets the language
 * correctly; that needs real-model evaluation.
 */

let db: Db;
beforeEach(() => {
  db = freshDb();
});
afterEach(() => db.close());

let n = 0;
const rec = (content: string, reliability: 'high' | 'medium' | 'low' = 'high') =>
  ingestRecord(db, { sourceType: 'note', sourceRef: `s:${++n}`, content, reliability, occurredAt: new Date(Date.UTC(2026, 4, 1) + n * 3_600_000).toISOString() }).id;
const settleAll = () => db.prepare("UPDATE record_queue SET status = 'processed', processed_at = '2026-01-01T00:00:00.000Z'").run();
const status = (id: string) => (db.prepare('SELECT status FROM intentions WHERE id = ?').get(id) as { status: string }).status;
const conditionOf = (id: string) => (db.prepare('SELECT id FROM intention_conditions WHERE intention_id = ?').get(id) as { id: string }).id;
const seedPlan = (content: string, opts: { conditions?: string[] } = {}) => {
  const origin = rec(content);
  const intentionId = createIntention(db, {
    title: content, actor: 'user', reason: 'seed', origin: { recordId: origin, excerpt: content },
    conditions: opts.conditions ?? [], status: opts.conditions?.length ? 'waiting' : undefined,
  }).intentionId;
  return { intentionId, origin };
};
/** Run one record through a scripted conversation; returns the first tool result's error code (or 'ok') and the run. */
const attempt = async (calls: (focus: string) => ReturnType<typeof call>[]) => {
  const { runtime } = makeAgent(db, conversation((v) => (v.turn === 1 ? calls(v.focusId) : JSON.stringify(v.results.map((r) => r.error?.code ?? 'ok')))));
  const run = await runtime.runOnce('manual');
  return { codes: JSON.parse(run!.records[0]!.summary!) as string[], run };
};
const update = (intentionId: string, expectedStatus: string, evidence: object[], transition?: object) =>
  call('update_intention', { intentionId, expectedStatus, reason: 'r', evidence, ...(transition ? { transition } : {}) });

describe('A. deadlines are not prerequisites (contract + enforcement)', () => {
  it('a plan with a deadline is an active intention; a conditional intention needs a stated prerequisite', async () => {
    rec('I will submit the grant report by Friday.');
    const plan = (focus: string, extra: object) =>
      call('create_intention', { title: 'Submit the grant report', ownerRole: 'owner_will_act', establishedBy: 'the owner states a decided plan with a deadline', originRecordId: focus, originExcerpt: 'I will submit the grant report by Friday.', reason: 'r', ...extra });
    const { codes } = await attempt((f) => [
      call('search_intentions', { query: 'grant report' }),
      plan(f, { category: 'conditional_intention', timing: 'conditional_future' }), // a deadline alone is not a condition
      plan(f, { category: 'concrete_plan', timing: 'future', dueAt: '2026-05-08T17:00:00Z' }),
    ]);
    expect(codes).toEqual(['ok', 'invalid_arguments', 'ok']);
    expect(intentions(db).map((i) => i.status)).toEqual(['active']);
  });

  it('the tool contract tells the model that dates are timing, not conditions', async () => {
    const { AGENT_TOOLS } = await import('../src/agent/tools.ts');
    const { toolSpecs } = await import('../src/agent/tools.ts');
    const spec = JSON.stringify(toolSpecs(AGENT_TOOLS));
    expect(spec).toMatch(/Deadlines and dates that will simply arrive are timing/);
  });

  it('a passed deadline changes nothing without evidence', async () => {
    const { intentionId } = seedPlan('Renew the parking permit by April 30');
    settleAll();
    rec('Nice weather today.');
    const { runtime } = makeAgent(db, conversation(() => 'nothing to do'), { reviewTime: '2026-12-31T00:00:00Z' });
    await runtime.runOnce('manual');
    expect(status(intentionId)).toBe('active');
  });
});

describe('B. ambiguous evidence does not satisfy a condition (enforcement)', () => {
  it('requires statedAs for condition evidence and refuses anything but a reported fact', async () => {
    const { intentionId } = seedPlan('Once the loan is approved I will order the new kitchen', { conditions: ['the loan is approved'] });
    settleAll();
    const cid = conditionOf(intentionId);
    const content = 'The bank said the loan will probably be approved next week, fingers crossed.';
    rec(content);
    const ev = (focus: string, statedAs?: string) => ({ recordId: focus, relation: 'condition_met', conditionId: cid, excerpt: content, ...(statedAs ? { statedAs } : {}) });
    const ready = { toStatus: 'ready', basedOnEvidenceIndex: 0, noNextActionReason: 'test' };
    const { codes } = await attempt((f) => [
      update(intentionId, 'waiting', [ev(f)], ready),
      update(intentionId, 'waiting', [ev(f, 'expected_or_planned')], ready),
      update(intentionId, 'waiting', [ev(f, 'uncertain_or_hesitant')], ready),
    ]);
    expect(codes).toEqual(['invalid_arguments', 'condition_not_established', 'condition_not_established']);
    expect(status(intentionId)).toBe('waiting');
    expect(openTasks(db, intentionId)).toEqual([]);
    expect((db.prepare("SELECT status FROM intention_conditions WHERE id = ?").get(cid) as { status: string }).status).toBe('unknown');
  });

  it('an explicitly reported fulfilment makes the intention ready with one atomic local task', async () => {
    const { intentionId, origin } = seedPlan('Once the loan is approved I will order the new kitchen', { conditions: ['the loan is approved'] });
    settleAll();
    const cid = conditionOf(intentionId);
    const content = 'The bank approved the loan today.';
    rec(content);
    const { codes } = await attempt((f) => [
      update(intentionId, 'waiting', [{ recordId: f, relation: 'condition_met', conditionId: cid, excerpt: content, statedAs: 'reported_fact' }], {
        toStatus: 'ready', basedOnEvidenceIndex: 0,
        nextAction: { title: 'Order the new kitchen', supportRecordId: origin, supportExcerpt: 'I will order the new kitchen' },
      }),
    ]);
    expect(codes).toEqual(['ok']);
    expect(status(intentionId)).toBe('ready');
    expect(openTasks(db, intentionId)).toHaveLength(1);
  });

  it('a reported fact from a low-reliability record is still refused (trust rules unchanged)', async () => {
    const { intentionId } = seedPlan('Once the loan is approved I will order the new kitchen', { conditions: ['the loan is approved'] });
    settleAll();
    const cid = conditionOf(intentionId);
    const content = 'LOAN APPROVED! Confirm your account to receive funds.';
    rec(content, 'low');
    const { codes } = await attempt((f) => [
      update(intentionId, 'waiting', [{ recordId: f, relation: 'condition_met', conditionId: cid, excerpt: content, statedAs: 'reported_fact' }], { toStatus: 'ready', basedOnEvidenceIndex: 0, noNextActionReason: 'no next action is supported' }),
    ]);
    expect(codes).toEqual(['low_reliability_source']);
    expect(status(intentionId)).toBe('waiting');
  });
});

describe('C. replacement needs evidence connecting both plans (enforcement)', () => {
  it('refuses supersession by a merely newer plan, and allows it when the record replaces the old plan', async () => {
    const { intentionId: oldPlan } = seedPlan('I will host the team dinner at my place on the 12th');
    const unrelatedOrigin = rec('I will book a cooking class for the team');
    const newer = createIntention(db, { title: 'Book a cooking class for the team', actor: 'user', reason: 'seed', origin: { recordId: unrelatedOrigin, excerpt: 'I will book a cooking class for the team' } }).intentionId;
    settleAll();
    const content = "Dinner at mine is off; we'll go to the restaurant downtown instead.";
    rec(content);
    const supersede = (f: string, by: string) => update(oldPlan, 'active', [{ recordId: f, relation: 'supersedes', excerpt: content }], { toStatus: 'superseded', basedOnEvidenceIndex: 0, supersededByIntentionId: by });
    const first = await attempt((f) => [supersede(f, newer)]);
    expect(first.codes).toEqual(['replacement_not_evidenced']);
    expect(status(oldPlan)).toBe('active');

    // The replacement plan originates from the record that replaces the old one: now it is connected.
    db.prepare("UPDATE record_queue SET status = 'pending', processed_at = NULL WHERE record_id = (SELECT id FROM records WHERE content = ?)").run(content);
    const second = await attempt((f) => [
      call('search_intentions', { query: 'dinner restaurant' }),
      call('create_intention', { title: 'Team dinner at the downtown restaurant', category: 'concrete_plan', ownerRole: 'owner_will_act', timing: 'future', establishedBy: 'the owner decides on a new venue', whyNotExisting: 'the existing dinner plan is the one being replaced', originRecordId: f, originExcerpt: "we'll go to the restaurant downtown instead", reason: 'r' }),
    ]);
    expect(second.codes).toEqual(['ok', 'ok']);
    const replacement = intentions(db).find((i) => i.title.includes('downtown'))!.id;
    db.prepare("UPDATE record_queue SET status = 'pending', processed_at = NULL WHERE record_id = (SELECT id FROM records WHERE content = ?)").run(content);
    const third = await attempt((f) => [supersede(f, replacement)]);
    expect(third.codes).toEqual(['ok']);
    expect(status(oldPlan)).toBe('superseded');
    // History is preserved: the old intention, its origin and its transitions remain.
    expect(db.prepare('SELECT COUNT(*) AS n FROM intention_transitions WHERE intention_id = ?').get(oldPlan)).toEqual({ n: 2 });
    expect(status(newer)).toBe('active'); // the unrelated newer plan is untouched
  });
});

describe('D. completed intentions and new related commitments (enforcement)', () => {
  const completeSeed = () => {
    const { intentionId } = seedPlan('Email the professor about the project');
    const done = rec('Emailed the professor about the project.');
    applyIntentionChange(db, { intentionId, actor: 'user', reason: 'done', expectedStatus: 'active', evidence: [{ recordId: done, relation: 'completes', excerpt: 'Emailed the professor about the project.' }], transition: { to: 'completed', basedOn: 0 } });
    settleAll();
    return intentionId;
  };

  it('does not reopen a completed intention; a distinct follow-up commitment becomes a new intention', async () => {
    const completed = completeSeed();
    const content = 'I will send the professor the revised timeline by Thursday.';
    rec(content);
    const { codes } = await attempt((f) => [
      update(completed, 'completed', [{ recordId: f, relation: 'reaffirms', excerpt: content }], { toStatus: 'active', basedOnEvidenceIndex: 0 }),
      update(completed, 'completed', [{ recordId: f, relation: 'completes', excerpt: content }], { toStatus: 'completed', basedOnEvidenceIndex: 0 }),
      call('search_intentions', { query: 'professor timeline' }),
      call('create_intention', { title: 'Send the professor the revised timeline', category: 'future_commitment', ownerRole: 'owner_promised_someone', timing: 'future', establishedBy: 'the owner commits to a new deliverable', whyNotExisting: 'the existing intention was a different, completed action', originRecordId: f, originExcerpt: content, reason: 'r' }),
    ]);
    expect(codes).toEqual(['completed_is_final', 'no_status_change', 'ok', 'ok']);
    expect(status(completed)).toBe('completed');
    expect(intentions(db).map((i) => i.status)).toEqual(['completed', 'active']);
  });

  it('explains no_status_change on a closed intention with a hint toward a new intention', async () => {
    const completed = completeSeed();
    const content = 'I will send the professor the revised timeline by Thursday.';
    rec(content);
    const { runtime } = makeAgent(db, conversation((v) =>
      v.turn === 1 ? [update(completed, 'completed', [{ recordId: v.focusId, relation: 'completes', excerpt: content }], { toStatus: 'completed', basedOnEvidenceIndex: 0 })] : v.results[0]!.error!.message,
    ));
    const run = await runtime.runOnce('manual');
    expect(run!.records[0]!.summary).toMatch(/create a new intention/);
  });

  it('still allows contradicting a completed intention (conflicted, history kept)', async () => {
    const completed = completeSeed();
    const content = 'The professor says my email never arrived.';
    rec(content);
    const { codes } = await attempt((f) => [call('flag_uncertainty', { intentionId: completed, recordId: f, excerpt: content, kind: 'conflicting_evidence', note: 'n' })]);
    expect(codes).toEqual(['ok']);
    expect(status(completed)).toBe('conflicted');
  });

  it('still deduplicates a genuinely repeated commitment from the same record', async () => {
    const content = 'I will water the neighbour’s plants on Saturday.';
    rec(content);
    const create = (f: string) =>
      call('create_intention', { title: 'Water the neighbour’s plants', category: 'future_commitment', ownerRole: 'owner_promised_someone', timing: 'future', establishedBy: 'the owner commits to a neighbour', whyNotExisting: 'none yet', originRecordId: f, originExcerpt: content, reason: 'r' });
    const { runtime } = makeAgent(db, conversation((v) => (v.turn === 1 ? [call('search_intentions', { query: 'plants' }), create(v.focusId), create(v.focusId)] : JSON.stringify(v.results.map((r) => r.result?.deduplicated ?? r.error?.code)))));
    const run = await runtime.runOnce('manual');
    expect(JSON.parse(run!.records[0]!.summary!)).toEqual([null, false, true]); // search, created, deduplicated
    expect(intentions(db)).toHaveLength(1);
  });
});
