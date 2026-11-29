import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/connection.ts';
import { createIntention } from '../src/services/intentions.ts';
import { ingestRecord } from '../src/services/records.ts';
import { call, conversation, intentions, makeAgent, toolEvents } from './support/agent-harness.ts';
import { count, freshDb } from './helpers.ts';

/*
 * Phase 4.8: semantic coverage review and the stricter creation contract.
 * Deterministic enforcement tests with scripted models; real-model judgment is
 * measured separately in the paid evaluation.
 */

let db: Db;
beforeEach(() => {
  db = freshDb();
});
afterEach(() => db.close());

let n = 0;
const rec = (content: string, opts: { sourceType?: 'note' | 'chat'; reliability?: 'high' | 'medium' } = {}) =>
  ingestRecord(db, {
    sourceType: opts.sourceType ?? 'note', sourceRef: `c:${++n}`, content, reliability: opts.reliability ?? 'high',
    occurredAt: new Date(Date.UTC(2026, 6, 1, 9) + n * 60_000).toISOString(),
  }).id;
const settle = (id: string) => db.prepare("UPDATE record_queue SET status = 'processed', processed_at = '2026-01-01T00:00:00.000Z' WHERE record_id = ?").run(id);
const seed = (title: string, content: string) => {
  const origin = rec(content);
  settle(origin);
  return createIntention(db, { title, actor: 'user', reason: 'seed', origin: { recordId: origin, excerpt: content } }).intentionId;
};
const plan = (focus: string, excerpt: string, extra: object = {}) =>
  call('create_intention', {
    title: excerpt, category: 'concrete_plan', ownerRole: 'owner_will_act', timing: 'future',
    establishedBy: 'the owner states a decided plan', originRecordId: focus, originExcerpt: excerpt, reason: 'r', ...extra,
  });
const coverage = (items: object[]) => call('submit_coverage', { items });
const ON = { coverageReview: true } as const;
const outputs = (runId: string, tool: string) =>
  (db.prepare('SELECT output_json FROM tool_events WHERE agent_run_id = ? AND tool_name = ? ORDER BY rowid').all(runId, tool) as { output_json: string | null }[]).map((r) =>
    r.output_json ? JSON.parse(r.output_json) : null,
  );

describe('coverage review: multiple independent items', () => {
  it('accepts a review where every item is either handled with matching evidence or legitimately needs no action', async () => {
    const existing = seed('Return the library books', 'Return the library books by Friday.');
    const focusText = 'Returned the library books. Need to book a dentist cleaning. Would love to learn the cello someday.';
    rec(focusText);
    let created = '';
    const { runtime } = makeAgent(
      db,
      conversation((v) => {
        if (v.turn === 1) return [call('search_intentions', { query: 'library dentist cello' })];
        if (v.turn === 2) {
          return [
            call('update_intention', { intentionId: existing, expectedStatus: 'active', reason: 'done', evidence: [{ recordId: v.focusId, relation: 'completes', excerpt: 'Returned the library books.' }], transition: { toStatus: 'completed', basedOnEvidenceIndex: 0 } }),
            plan(v.focusId, 'Need to book a dentist cleaning.', { whyNotExisting: 'the only candidate is about library books' }),
          ];
        }
        if (v.turn === 3) {
          created = v.results[2]!.result.intentionId;
          return [coverage([
            { excerpt: 'Returned the library books.', category: 'completion', handling: 'handled', intentionId: existing },
            { excerpt: 'Need to book a dentist cleaning.', category: 'new_commitment', handling: 'handled', intentionId: created },
            { excerpt: 'Would love to learn the cello someday.', category: 'wish_or_hypothetical', handling: 'no_action_needed' },
          ])];
        }
        return 'Completed one intention, created one, a wish needed no action.';
      }),
      ON,
    );
    const run = await runtime.runOnce('manual');
    expect(outputs(run!.runId, 'submit_coverage')).toEqual([{ accepted: true, items: 3 }]);
    expect(run!.records[0]).toMatchObject({ status: 'processed', coverage: { status: 'complete', items: 3, issues: 0, reviewRequests: 0 } });
    expect(intentions(db).map((i) => i.status).sort()).toEqual(['active', 'completed']);
  });

  it('catches claimed-but-unrecorded handling, asks once to fix it, and accepts the corrected review', async () => {
    const existing = seed('Send Lina the slides', 'I will send Lina the slides.');
    rec('Sent Lina the slides this morning. Also booked the car service for Tuesday.');
    const { runtime, provider } = makeAgent(
      db,
      conversation((v) => {
        const last = v.req.messages.at(-1)!;
        const fixRequested = last.role === 'user' && /coverage review found/.test(last.content as string);
        if (v.turn === 1) {
          // Wrongly records the completion as a reaffirmation, then claims it was handled as completion.
          return [call('update_intention', { intentionId: existing, expectedStatus: 'active', reason: 'r', evidence: [{ recordId: v.focusId, relation: 'reaffirms', excerpt: 'Sent Lina the slides' }] })];
        }
        if (v.turn === 2) {
          return [coverage([
            { excerpt: 'Sent Lina the slides this morning.', category: 'completion', handling: 'handled', intentionId: existing },
            { excerpt: 'booked the car service for Tuesday', category: 'already_done_no_intention', handling: 'no_action_needed' },
          ])];
        }
        if (fixRequested) {
          return [
            call('update_intention', { intentionId: existing, expectedStatus: 'active', reason: 'it was sent', evidence: [{ recordId: v.focusId, relation: 'completes', excerpt: 'Sent Lina the slides this morning.' }], transition: { toStatus: 'completed', basedOnEvidenceIndex: 0 } }),
            coverage([
              { excerpt: 'Sent Lina the slides this morning.', category: 'completion', handling: 'handled', intentionId: existing },
              { excerpt: 'booked the car service for Tuesday', category: 'already_done_no_intention', handling: 'no_action_needed' },
            ]),
          ];
        }
        return 'done';
      }),
      ON,
    );
    const run = await runtime.runOnce('manual');
    expect(outputs(run!.runId, 'submit_coverage')).toEqual([{ accepted: false, items: 2 }, { accepted: true, items: 2 }]);
    const firstReview = JSON.parse((db.prepare("SELECT input_json FROM tool_events WHERE tool_name = 'submit_coverage' ORDER BY rowid LIMIT 1").get() as any).input_json);
    expect(firstReview.items).toHaveLength(2);
    expect(intentions(db)[0]!.status).toBe('completed');
    expect(run!.records[0]!.coverage).toMatchObject({ status: 'complete', reviewRequests: 1 });
    expect(provider.calls).toBe(5);
  });

  it('flags excerpts that are not in the focus record, items with nothing to handle, and missing notes', async () => {
    rec('Lunch with Ana was nice.');
    const { runtime } = makeAgent(
      db,
      conversation((v) =>
        v.turn === 1
          ? [coverage([
              { excerpt: 'Dinner with Ana', category: 'other_no_action', handling: 'no_action_needed' },
              { excerpt: 'Lunch with Ana was nice.', category: 'casual_suggestion', handling: 'handled', intentionId: 'int_x' },
              { excerpt: 'Lunch with Ana', category: 'renewed_commitment', handling: 'no_action_needed' },
            ])]
          : 'done',
      ),
      ON,
    );
    await runtime.runOnce('manual');
    const result = JSON.parse((db.prepare("SELECT output_json FROM tool_events WHERE tool_name = 'submit_coverage'").get() as any).output_json);
    expect(result).toEqual({ accepted: false, items: 3 });
    const full = db.prepare("SELECT tool_name FROM tool_events WHERE tool_name = 'submit_coverage'").all();
    expect(full.length).toBeGreaterThanOrEqual(1);
  });
});

describe('coverage review is bounded and never fails a record', () => {
  it('asks at most twice, then finishes with coverage recorded as missing', async () => {
    rec('Nothing much today.');
    const { runtime, provider } = makeAgent(db, conversation(() => 'Nothing to do.'), ON);
    const run = await runtime.runOnce('manual');
    expect(provider.calls).toBe(3); // the answer, plus two review requests
    expect(run!.records[0]).toMatchObject({ status: 'processed', coverage: { status: 'missing', reviewRequests: 2 } });
  });

  it('accepts a legitimate no-action outcome on the first review', async () => {
    rec('Someday it would be fun to visit Lapland.');
    const { runtime, provider } = makeAgent(
      db,
      conversation((v) => (v.turn === 1 ? [coverage([{ excerpt: 'it would be fun to visit Lapland', category: 'wish_or_hypothetical', handling: 'no_action_needed' }])] : 'A wish; nothing to track.')),
      ON,
    );
    const run = await runtime.runOnce('manual');
    expect(provider.calls).toBe(2);
    expect(run!.records[0]).toMatchObject({ status: 'processed', coverage: { status: 'complete', reviewRequests: 0 } });
    expect(count(db, 'intentions')).toBe(0);
  });

  it('stops for cancellation during the review', async () => {
    const id = rec('Call the bank.');
    let runtimeRef: { cancel(): boolean } | null = null;
    const agent = makeAgent(
      db,
      conversation((v) => {
        const last = v.req.messages.at(-1)!;
        if (last.role === 'user' && /Coverage review/.test(last.content as string)) runtimeRef!.cancel();
        return 'done';
      }),
      ON,
    );
    runtimeRef = agent.runtime;
    const run = await agent.runtime.runOnce('manual');
    expect(run).toMatchObject({ outcome: 'cancelled' });
    expect(run!.records[0]).toMatchObject({ status: 'released', reason: 'cancelled' });
    expect(db.prepare('SELECT status, attempts FROM record_queue WHERE record_id = ?').get(id)).toEqual({ status: 'pending', attempts: 0 });
  });

  it('stops when the budget runs out during the review', async () => {
    rec('Call the bank.');
    const { runtime, provider } = makeAgent(db, conversation(() => 'done'), { ...ON, budget: { maxModelRequests: 2 } });
    const run = await runtime.runOnce('manual');
    expect(provider.calls).toBe(2);
    expect(run).toMatchObject({ outcome: 'budget_exhausted' });
    expect(run!.records[0]).toMatchObject({ status: 'released', reason: 'budget_exhausted' });
  });

  it('is off when disabled', async () => {
    rec('Call the bank.');
    const { runtime, provider } = makeAgent(db, conversation(() => 'done'), { coverageReview: false });
    const run = await runtime.runOnce('manual');
    expect(provider.calls).toBe(1);
    expect(run!.records[0]!.coverage).toMatchObject({ status: 'disabled' });
  });
});

describe('intention creation contract', () => {
  async function tryCreate(content: string, args: (focus: string) => object, opts: { sourceType?: 'note' | 'chat'; search?: boolean; owner?: boolean } = {}) {
    rec(content, { sourceType: opts.sourceType });
    const { runtime } = makeAgent(
      db,
      conversation((v) => (v.turn === 1 ? [...(opts.search === false ? [] : [call('search_intentions', { query: v.focus.untrusted_content.slice(0, 120) })]), call('create_intention', args(v.focusId))] : 'done')),
      { owner: opts.owner === false ? null : { name: 'Rosa Example' } },
    );
    const run = await runtime.runOnce('manual');
    const out = outputs(run!.runId, 'create_intention')[0];
    const event = toolEvents(db, run!.runId).find((e) => e.tool === 'create_intention')!;
    return { out, event };
  }
  const base = (focus: string, excerpt: string) => ({
    title: 'A plan', category: 'concrete_plan', ownerRole: 'owner_will_act', timing: 'future',
    establishedBy: 'the owner states a decided plan', originRecordId: focus, originExcerpt: excerpt, reason: 'r',
  });

  it('refuses already-performed actions', async () => {
    const { out } = await tryCreate('Paid the parking ticket today.', (f) => ({ ...base(f, 'Paid the parking ticket today.'), timing: 'already_done' }));
    expect(out).toEqual({ error: 'already_done' });
    expect(count(db, 'intentions')).toBe(0);
  });

  it('refuses structurally inconsistent proposals', async () => {
    for (const bad of [
      { category: 'conditional_intention', timing: 'future' }, // no conditions, wrong timing
      { category: 'accepted_request', ownerRole: 'owner_will_act' },
      { category: 'concrete_plan', timing: 'conditional_future' },
      { establishedBy: 'short' },
    ]) {
      const { event } = await tryCreate('I will repaint the shed.', (f) => ({ ...base(f, 'I will repaint the shed.'), ...bad }));
      expect(event.status).toBe('failed');
    }
    expect(count(db, 'intentions')).toBe(0);
  });

  it('requires investigating existing candidates before creating a new intention', async () => {
    seed('Repaint the shed', 'I will repaint the shed.');
    const { out } = await tryCreate('Repaint the shed this weekend, finally.', (f) => base(f, 'Repaint the shed this weekend'));
    expect(out).toEqual({ error: 'explain_existing_candidates' });
    const { out: ok } = await tryCreate('Repaint the shed this weekend, finally.', (f) => ({ ...base(f, 'Repaint the shed this weekend'), title: 'Repaint shed (2)', whyNotExisting: 'test: deliberately distinct' }));
    expect(ok.intentionId).toMatch(/^int_/);
  });

  it("accepts an accepted request from the owner's own chat line, refuses a third party's line", async () => {
    const chat = '[Jul 1, 9:00 AM] Tom: can you feed my cat on Saturday?\n[Jul 1, 9:05 AM] Rosa: sure, I will feed her Saturday morning';
    const accepted = (f: string) => ({ ...base(f, 'sure, I will feed her Saturday morning'), category: 'accepted_request', ownerRole: 'owner_accepted_request' });
    expect((await tryCreate(chat, accepted, { sourceType: 'chat' })).out.intentionId).toMatch(/^int_/);
    const thirdParty = (f: string) => ({ ...base(f, 'can you feed my cat on Saturday?'), title: 'Feed Tom cat', category: 'accepted_request', ownerRole: 'owner_accepted_request', whyNotExisting: 'test: checking the owner rule' });
    expect((await tryCreate(chat, thirdParty, { sourceType: 'chat' })).out).toEqual({ error: 'not_owner_words' });
  });
});

describe('coverage checks the evidence behind each claimed category', () => {
  async function review(item: object, prep: (focus: string, intentionId: string) => ReturnType<typeof call>[]) {
    const intentionId = seed('Mail the tax form', 'I need to mail the tax form.');
    rec('Mailed the tax form at lunch. Still need to call about the refund.');
    const { runtime } = makeAgent(
      db,
      conversation((v) => (v.turn === 1 ? [...prep(v.focusId, intentionId), coverage([{ ...item, intentionId }])] : 'done')),
      ON,
    );
    await runtime.runOnce('manual');
    return JSON.parse((db.prepare("SELECT output_json FROM tool_events WHERE tool_name = 'submit_coverage' ORDER BY rowid LIMIT 1").get() as any).output_json);
  }

  it('a completion claim needs completes evidence; a renewal is satisfied by reaffirms', async () => {
    expect(await review({ excerpt: 'Mailed the tax form at lunch.', category: 'completion', handling: 'handled' }, () => [])).toEqual({ accepted: false, items: 1 });
    db.close();
    db = freshDb();
    expect(
      await review({ excerpt: 'Mailed the tax form at lunch.', category: 'renewed_commitment', handling: 'handled' }, (focus, id) => [
        call('update_intention', { intentionId: id, expectedStatus: 'active', reason: 'r', evidence: [{ recordId: focus, relation: 'reaffirms', excerpt: 'Mailed the tax form' }] }),
      ]),
    ).toEqual({ accepted: true, items: 1 });
  });

  it('a refused change can be reported as not_applied with a note (e.g. stale or untrusted evidence)', async () => {
    expect(
      await review({ excerpt: 'Mailed the tax form at lunch.', category: 'completion', handling: 'not_applied', note: 'backend refused: older than the current state' }, () => []),
    ).toEqual({ accepted: true, items: 1 });
  });
});
