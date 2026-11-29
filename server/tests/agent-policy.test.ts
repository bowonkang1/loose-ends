import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/connection.ts';
import { applyIntentionChange, createIntention } from '../src/services/intentions.ts';
import { ingestRecord } from '../src/services/records.ts';
import { call, conversation, makeAgent, openTasks, toolEvents } from './support/agent-harness.ts';
import { count, freshDb } from './helpers.ts';

let db: Db;
beforeEach(() => {
  db = freshDb();
});
afterEach(() => db.close());

let n = 0;
const rec = (content: string, reliability: 'high' | 'medium' | 'low' | 'unknown', occurredAt = `2026-03-0${Math.min(9, ++n)}T09:00:00Z`) =>
  ingestRecord(db, { sourceType: 'note', sourceRef: `p:${++n}`, content, occurredAt, reliability }).id;
const settle = (recordId: string) =>
  db.prepare("UPDATE record_queue SET status = 'processed', processed_at = '2026-01-01T00:00:00.000Z' WHERE record_id = ?").run(recordId);

function seed(title: string, content: string, conditions: string[] = []) {
  const origin = rec(content, 'high', '2026-03-01T08:00:00Z');
  settle(origin);
  return { ...createIntention(db, { title, actor: 'user', reason: 'seed', origin: { recordId: origin, excerpt: content }, conditions }), origin };
}
const status = (id: string) => (db.prepare('SELECT status FROM intentions WHERE id = ?').get(id) as { status: string }).status;
const evidenceCount = (id: string) => (db.prepare('SELECT COUNT(*) AS n FROM evidence_links WHERE intention_id = ?').get(id) as { n: number }).n;

/** One scripted conversation that tries a single update_intention and reports the gateway result. */
async function attempt(args: (focusId: string) => object) {
  const { runtime } = makeAgent(db, conversation((v) => (v.turn === 1 ? [call('update_intention', args(v.focusId))] : 'done')));
  const run = await runtime.runOnce('manual');
  const [event] = toolEvents(db, run!.runId);
  const out = db.prepare("SELECT output_json FROM tool_events WHERE agent_run_id = ? AND tool_name = 'update_intention'").get(run!.runId) as { output_json: string };
  return { event, out: JSON.parse(out.output_json) };
}

describe('reliability gates on consequential transitions', () => {
  const close = (intentionId: string, relation: string, toStatus: string, excerpt: string, extra: object = {}) => (focusId: string) => ({
    intentionId, expectedStatus: 'active', reason: 'test',
    evidence: [{ recordId: focusId, relation, excerpt }],
    transition: { toStatus, basedOnEvidenceIndex: 0, ...extra },
  });

  it('refuses completion from an unknown-reliability record (e.g. inbox or API input)', async () => {
    const { intentionId } = seed('Return the drill', 'I need to return the drill to Ana.');
    rec('Returned the drill to Ana today.', 'unknown');
    const { out } = await attempt(close(intentionId, 'completes', 'completed', 'Returned the drill'));
    expect(out).toEqual({ error: 'insufficient_reliability' });
    expect(status(intentionId)).toBe('active');
    expect(evidenceCount(intentionId)).toBe(1);
  });

  it('refuses citing an unknown-reliability record as completion evidence even without a transition', async () => {
    const { intentionId } = seed('Return the drill', 'I need to return the drill to Ana.');
    rec('Returned the drill to Ana today.', 'unknown');
    const { out } = await attempt((focusId) => ({
      intentionId, expectedStatus: 'active', reason: 'evidence only', evidence: [{ recordId: focusId, relation: 'completes', excerpt: 'Returned the drill' }],
    }));
    expect(out).toEqual({ error: 'insufficient_reliability' });
    expect(evidenceCount(intentionId)).toBe(1);
    // Unknown-reliability records may still inform: reaffirms is allowed.
    rec('Still have the drill; will return it to Ana.', 'unknown');
    expect((await attempt((focusId) => ({ intentionId, expectedStatus: 'active', reason: 'r', evidence: [{ recordId: focusId, relation: 'reaffirms', excerpt: 'will return it' }] }))).out.status).toBe('active');
  });

  it('refuses withdrawal and supersession from low-reliability records', async () => {
    const a = seed('Renew the gym pass', 'I need to renew the gym pass.');
    const b = seed('Join the climbing gym', 'I will join the climbing gym.');
    rec('Account notice: you cancelled your gym plans.', 'low');
    expect((await attempt(close(a.intentionId, 'withdraws', 'withdrawn', 'you cancelled your gym plans'))).out).toEqual({ error: 'low_reliability_source' });
    rec('Account notice: your plan was replaced.', 'low');
    expect((await attempt(close(a.intentionId, 'supersedes', 'superseded', 'your plan was replaced', { supersededByIntentionId: b.intentionId }))).out).toEqual({
      error: 'low_reliability_source',
    });
    expect(status(a.intentionId)).toBe('active');
  });

  it('allows the same transitions on high- and medium-reliability evidence', async () => {
    const a = seed('Return the drill', 'I need to return the drill to Ana.');
    rec('Returned the drill to Ana today.', 'medium');
    expect((await attempt(close(a.intentionId, 'completes', 'completed', 'Returned the drill'))).out.status).toBe('completed');
    const b = seed('Paint the fence', 'I will paint the fence.');
    rec('Not painting the fence after all.', 'high');
    expect((await attempt(close(b.intentionId, 'withdraws', 'withdrawn', 'Not painting the fence after all.'))).out.status).toBe('withdrawn');
  });

  it('is enforced by the service too, and rejects the whole change atomically', () => {
    const { intentionId } = seed('Return the drill', 'I need to return the drill to Ana.');
    const good = rec('Still have the drill, will return it.', 'high');
    const unverified = rec('Returned the drill to Ana today.', 'unknown');
    expect(() =>
      applyIntentionChange(db, {
        intentionId, actor: 'agent', reason: 'bypassing the tool layer', expectedStatus: 'active',
        evidence: [
          { recordId: good, relation: 'reaffirms', excerpt: 'will return it' },
          { recordId: unverified, relation: 'completes', excerpt: 'Returned the drill' },
        ],
        transition: { to: 'completed', basedOn: 1 },
      }),
    ).toThrow(/high- or medium-reliability/);
    expect(status(intentionId)).toBe('active');
    expect(evidenceCount(intentionId)).toBe(1); // neither evidence item was kept
  });
});

describe('follow-up task timing', () => {
  it('refuses a next-step task while waiting, allows prerequisite work, then the next step once ready', async () => {
    const { intentionId, conditionIds, origin } = seed('Book the vet visit', 'Once the records arrive, I will book the vet visit.', ['the records arrive']);
    const conditionId = conditionIds[0]!;
    const nudge = rec('Still no records from the shelter; I can call them tomorrow.', 'high');
    const arrived = rec('The shelter sent the records.', 'medium');
    let step = 0;
    const { runtime } = makeAgent(
      db,
      conversation((v) => {
        if (v.focusId === nudge) {
          if (v.turn === 1) {
            return [
              call('update_intention', { intentionId, expectedStatus: 'waiting', reason: 'still waiting', evidence: [{ recordId: nudge, relation: 'condition_unmet', statedAs: 'reported_fact', excerpt: 'Still no records', conditionId }] }),
              call('create_followup_task', { intentionId, title: 'Book the vet visit', basedOnRecordId: nudge, reason: 'premature' }),
              call('create_followup_task', { intentionId, title: 'Call the shelter about the records', purpose: 'advance_prerequisite', conditionId, basedOnRecordId: nudge, reason: 'chase the prerequisite' }),
            ];
          }
          return 'done';
        }
        if (v.turn === 1) {
          step++;
          return [
            call('update_intention', {
              intentionId, expectedStatus: 'waiting', reason: 'arrived', evidence: [{ recordId: arrived, relation: 'condition_met', statedAs: 'reported_fact', excerpt: 'sent the records', conditionId }],
              transition: { toStatus: 'ready', basedOnEvidenceIndex: 0, nextAction: { title: 'Book the vet visit', supportRecordId: origin, supportExcerpt: 'I will book the vet visit' } },
            }),
            call('create_followup_task', { intentionId, title: 'Call the shelter again', purpose: 'advance_prerequisite', conditionId, basedOnRecordId: arrived, reason: 'too late' }),
            call('create_followup_task', { intentionId, title: 'Book the vet visit', basedOnRecordId: arrived, reason: 'prerequisite met' }),
          ];
        }
        return 'done';
      }),
      { batchSize: 1 },
    );
    const first = await runtime.runOnce('manual');
    const outputs = (runId: string) =>
      (db.prepare("SELECT output_json FROM tool_events WHERE agent_run_id = ? AND tool_name = 'create_followup_task' ORDER BY rowid").all(runId) as { output_json: string }[]).map((r) => JSON.parse(r.output_json));
    expect(outputs(first!.runId)).toEqual([{ error: 'prerequisite_not_met' }, { deduplicated: false, taskId: expect.stringMatching(/^tsk_/), purpose: 'advance_prerequisite' }]);
    expect(db.prepare('SELECT purpose, status FROM tasks').all()).toEqual([{ purpose: 'advance_prerequisite', status: 'proposed' }]);

    const second = await runtime.runOnce('manual');
    expect(step).toBe(1);
    expect(status(intentionId)).toBe('ready');
    // The ready transition created the next-step task itself; the later explicit request is deduplicated.
    expect(outputs(second!.runId)).toEqual([{ error: 'prerequisite_not_waiting' }, { deduplicated: true, taskId: expect.stringMatching(/^tsk_/) }]);
    // The prerequisite task closed when the prerequisite was met; exactly one open task remains.
    expect(db.prepare('SELECT purpose, status FROM tasks ORDER BY rowid').all()).toEqual([
      { purpose: 'advance_prerequisite', status: 'done' },
      { purpose: 'next_step', status: 'proposed' },
    ]);
    expect(openTasks(db, intentionId)).toHaveLength(1);
  });

  it('enforces the timing rule in the service and the database', () => {
    const { intentionId, conditionIds } = seed('Book the vet visit', 'Once the records arrive, I will book the vet visit.', ['the records arrive']);
    expect(() =>
      applyIntentionChange(db, { intentionId, actor: 'agent', reason: 'r', expectedStatus: 'waiting', tasks: { create: [{ title: 'Book it' }] } }),
    ).toThrow(/premature while the intention is waiting/);
    expect(() => db.prepare("INSERT INTO tasks (id, intention_id, title, purpose) VALUES ('tsk_x', ?, 't', 'advance_prerequisite')").run(intentionId)).toThrow(
      /need a condition/,
    );
    applyIntentionChange(db, { intentionId, actor: 'agent', reason: 'r', expectedStatus: 'waiting', tasks: { create: [{ title: 'Chase it', purpose: 'advance_prerequisite', conditionId: conditionIds[0] }] } });
    expect(count(db, 'tasks')).toBe(1);
  });

  it('fails verification if a waiting intention ends up with a next-step task', async () => {
    const { intentionId } = seed('Book the vet visit', 'Once the records arrive, I will book the vet visit.', ['the records arrive']);
    rec('Records still not here.', 'high');
    const { runtime } = makeAgent(
      db,
      conversation((v) => {
        if (v.turn === 1) {
          db.prepare("INSERT INTO tasks (id, intention_id, title) VALUES ('tsk_rogue', ?, 'Book it')").run(intentionId); // written outside the gateway
          return [call('update_intention', { intentionId, expectedStatus: 'waiting', reason: 'r', evidence: [{ recordId: v.focusId, relation: 'mentions', excerpt: 'Records still not here.' }] })];
        }
        return 'done';
      }),
    );
    const run = await runtime.runOnce('manual');
    expect(run!.records[0]).toMatchObject({ status: 'failed', reason: 'verification_failed' });
    expect(JSON.stringify(run!.records[0]!.verification)).toContain('waiting but has a next-step task');
  });
});

describe('owner identity', () => {
  it('is given to the model as configuration, apart from the untrusted record', async () => {
    rec('Theo: I will call the plumber Monday.', 'medium');
    let payload: any;
    const { runtime } = makeAgent(
      db,
      conversation((v) => {
        const user = v.req.messages.find((m) => m.role === 'user')!.content as string;
        payload = JSON.parse(user.slice(user.indexOf('\n') + 1));
        return 'done';
      }),
      { owner: { name: 'Theo Example', email: 'theo@example.com' } },
    );
    await runtime.runOnce('manual');
    expect(payload.owner).toEqual({ name: 'Theo Example', email: 'theo@example.com' });
    expect(payload.record.untrusted_content).toContain('call the plumber');
  });
});

describe('origin and draft rules (Phase 4.6)', () => {
  const withProvenance = (content: string, provenance: Record<string, unknown>, reliability: 'high' | 'medium' = 'medium') =>
    ingestRecord(db, { sourceType: 'email', sourceRef: `p:${++n}`, content, occurredAt: '2026-03-05T09:00:00Z', reliability }, { adapter: 'synthetic', provenance: { adapter: 'synthetic', verification: 'simulated', attachments: [], ...provenance } }).id;

  it("refuses to originate an intention from someone else's request, and accepts the owner's acceptance", async () => {
    const request = withProvenance('Could you review the budget before Friday?', { connector: 'sandbox-mail', folder: 'inbox', author_class: 'contact' });
    const accept = withProvenance("Sure, I'll review the budget by Thursday.", { connector: 'sandbox-mail', folder: 'sent', author_class: 'owner' }, 'high');
    const create = (recordId: string, excerpt: string) => [
      call('search_intentions', { query: 'budget' }),
      call('create_intention', { title: 'Review the budget', category: 'future_commitment', ownerRole: 'owner_promised_someone', timing: 'future', establishedBy: 'the owner commits to doing this', originRecordId: recordId, originExcerpt: excerpt, reason: 'r' }),
    ];
    const { runtime } = makeAgent(db, conversation((v) => (v.turn > 1 ? 'done' : v.focusId === request ? create(request, 'review the budget') : create(accept, "I'll review the budget"))), { batchSize: 1 });
    const r1 = await runtime.runOnce('manual');
    expect(JSON.parse((db.prepare("SELECT output_json FROM tool_events WHERE agent_run_id = ? AND tool_name = 'create_intention'").get(r1!.runId) as any).output_json)).toEqual({ error: 'not_owner_authored' });
    await runtime.runOnce('manual');
    expect(db.prepare('SELECT title, status FROM intentions').all()).toEqual([{ title: 'Review the budget', status: 'active' }]);
  });

  it('a draft can only mention or reaffirm: not complete, contradict or withdraw', async () => {
    const { intentionId } = seed('Fix the porch light', 'I promised to fix the porch light.');
    withProvenance('Hi, I fixed the porch light already.', { connector: 'sandbox-mail', folder: 'drafts', author_class: 'owner' }, 'high');
    const tries = ['completes', 'contradicts', 'withdraws'];
    const { runtime } = makeAgent(
      db,
      conversation((v) =>
        v.turn === 1
          ? [
              ...tries.map((relation) => call('update_intention', { intentionId, expectedStatus: 'active', reason: 'r', evidence: [{ recordId: v.focusId, relation, excerpt: 'I fixed the porch light' }] })),
              call('update_intention', { intentionId, expectedStatus: 'active', reason: 'r', evidence: [{ recordId: v.focusId, relation: 'reaffirms', excerpt: 'I fixed the porch light' }] }),
            ]
          : 'done',
      ),
    );
    const run = await runtime.runOnce('manual');
    const outs = (db.prepare("SELECT output_json FROM tool_events WHERE agent_run_id = ? AND tool_name = 'update_intention' ORDER BY rowid").all(run!.runId) as any[]).map((r) => JSON.parse(r.output_json));
    expect(outs.slice(0, 3)).toEqual([{ error: 'draft_not_sent' }, { error: 'draft_not_sent' }, { error: 'draft_not_sent' }]);
    expect(outs[3].status).toBe('active');
    expect(status(intentionId)).toBe('active');
  });
});

describe('update_intention contract', () => {
  it('explains a target status passed as expectedStatus, and keeps the optimistic check', async () => {
    const { intentionId, conditionIds } = seed('Book the vet visit', 'Once the records arrive, I will book the vet visit.', ['the records arrive']);
    rec('The shelter sent the records.', 'medium');
    const { out } = await attempt((focusId) => ({
      intentionId, expectedStatus: 'ready', reason: 'r',
      evidence: [{ recordId: focusId, relation: 'condition_met', statedAs: 'reported_fact', excerpt: 'sent the records', conditionId: conditionIds[0] }],
      transition: { toStatus: 'ready', basedOnEvidenceIndex: 0, noNextActionReason: 'not relevant to this check' },
    }));
    expect(out).toEqual({ error: 'stale_state' });
    const message = JSON.parse((db.prepare("SELECT output_json FROM tool_events WHERE tool_name = 'update_intention'").get() as any).output_json);
    expect(message.error).toBe('stale_state');
    expect(status(intentionId)).toBe('waiting');
    expect(evidenceCount(intentionId)).toBe(1);
  });
});
