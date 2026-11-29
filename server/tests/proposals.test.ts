import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AGENT_TOOLS } from '../src/agent/tools.ts';
import { createApp } from '../src/app.ts';
import type { Db } from '../src/db/connection.ts';
import { applyIntentionChange, createIntention } from '../src/services/intentions.ts';
import { ingestRecord } from '../src/services/records.ts';
import { call, conversation, makeAgent } from './support/agent-harness.ts';
import { freshDb } from './helpers.ts';

/*
 * Phase 5.4: user-reviewable proposals. The agent may propose a consequential
 * change that unknown-reliability evidence cannot justify on its own; only the
 * user decides, through the API, after re-validation.
 */

let db: Db;
beforeEach(() => {
  db = freshDb();
});
afterEach(() => db.close());

let n = 0;
const rec = (content: string, reliability: 'high' | 'medium' | 'low' | 'unknown') =>
  ingestRecord(db, { sourceType: 'note', sourceRef: `p:${++n}`, content, reliability, occurredAt: new Date(Date.UTC(2026, 3, 1) + n * 60_000).toISOString() }).id;
const settleAll = () => db.prepare("UPDATE record_queue SET status = 'processed', processed_at = '2026-01-01T00:00:00.000Z'").run();
const json = { 'Content-Type': 'application/json' };
const status = (id: string) => (db.prepare('SELECT status FROM intentions WHERE id = ?').get(id) as { status: string }).status;

function setup() {
  const origin = rec('Return the drill to Morgan', 'high');
  const intentionId = createIntention(db, { title: 'Return the drill to Morgan', actor: 'user', reason: 'seed', origin: { recordId: origin, excerpt: 'Return the drill to Morgan' } }).intentionId;
  settleAll();
  const inbox = rec('Got the drill back, thanks! - Morgan', 'unknown');
  return { intentionId, inbox };
}
const propose = (intentionId: string, recordId: string, extra: object = {}) =>
  call('propose_change', { intentionId, expectedStatus: 'active', toStatus: 'completed', recordId, excerpt: 'Got the drill back, thanks!', rationale: 'Morgan confirms receipt', ...extra });
const agentProposes = async (intentionId: string, inbox: string) => {
  const { runtime } = makeAgent(db, conversation((v) => (v.turn === 1 ? [propose(intentionId, inbox)] : JSON.stringify(v.results[0]))));
  const run = await runtime.runOnce('manual');
  return { run, result: JSON.parse(run!.records[0]!.summary!) as { ok: boolean; result?: { proposalId: string }; error?: { code: string } }, runtime };
};

describe('agent proposals', () => {
  it('records a pending proposal from unknown-reliability evidence and changes nothing else', async () => {
    const { intentionId, inbox } = setup();
    const { run, result } = await agentProposes(intentionId, inbox);
    expect(run).toMatchObject({ outcome: 'completed' });
    expect(result.ok).toBe(true);
    expect(status(intentionId)).toBe('active');
    expect(db.prepare('SELECT status, decided_by, from_status, to_status, relation FROM change_proposals').all()).toEqual([
      { status: 'pending', decided_by: null, from_status: 'active', to_status: 'completed', relation: 'completes' },
    ]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM evidence_links WHERE record_id = ?').get(inbox)).toEqual({ n: 0 });
  });

  it('refuses proposals the agent should not make', async () => {
    const { intentionId } = setup();
    settleAll();
    const cases = [
      ['Got the drill back, thanks!', 'high', {}, 'use_update_intention'],
      ['Got the drill back, thanks!', 'low', {}, 'low_reliability_source'],
      ['Something else entirely', 'unknown', {}, 'excerpt_not_found'],
      ['Got the drill back, thanks!', 'unknown', { expectedStatus: 'waiting' }, 'stale_state'],
    ] as const;
    for (const [content, reliability, extra, code] of cases) {
      const recordId = rec(content, reliability);
      const { runtime } = makeAgent(db, conversation((v) => (v.turn === 1 ? [propose(intentionId, recordId, extra)] : v.results[0]!.error?.code ?? 'ok')));
      const run = await runtime.runOnce('manual');
      expect(run!.records.find((r) => r.summary)?.summary).toBe(code);
      settleAll();
    }
    expect(db.prepare('SELECT COUNT(*) AS n FROM change_proposals').get()).toEqual({ n: 0 });
  });

  it('still refuses to apply the change directly from unknown-reliability evidence', async () => {
    const { intentionId, inbox } = setup();
    const { runtime } = makeAgent(db, conversation((v) =>
      v.turn === 1
        ? [call('update_intention', { intentionId, expectedStatus: 'active', reason: 'r', evidence: [{ recordId: inbox, relation: 'completes', excerpt: 'Got the drill back, thanks!' }], transition: { toStatus: 'completed', basedOnEvidenceIndex: 0 } })]
        : v.results[0]!.error!.code,
    ));
    const run = await runtime.runOnce('manual');
    expect(run!.records[0]!.summary).toBe('insufficient_reliability');
    expect(status(intentionId)).toBe('active');
  });

  it('gives the agent no way to decide proposals', () => {
    expect(AGENT_TOOLS.map((t) => t.name).filter((name) => /approve|decid|confirm|accept/.test(name))).toEqual([]);
  });
});

describe('user decisions', () => {
  it('applies an approved proposal as a user transition, without changing the source reliability', async () => {
    const { intentionId, inbox } = setup();
    const { result, runtime } = await agentProposes(intentionId, inbox);
    const app = createApp({ db, agent: () => runtime });
    const id = result.result!.proposalId;
    expect((await request(app).get('/api/proposals?status=pending')).body.items.map((p: { id: string }) => p.id)).toEqual([id]);
    expect((await request(app).get(`/api/proposals/${id}`)).body.record).toMatchObject({ reliability: 'unknown' });
    const res = await request(app).post(`/api/proposals/${id}/decision`).set(json).send({ decision: 'approve', note: 'yes, I gave it back' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'applied', proposal: { status: 'applied', decidedBy: 'user', decisionNote: 'yes, I gave it back' } });
    expect(status(intentionId)).toBe('completed');
    expect(db.prepare('SELECT actor, to_status FROM intention_transitions WHERE id = ?').get(res.body.transitionId)).toEqual({ actor: 'user', to_status: 'completed' });
    expect(db.prepare('SELECT reliability FROM records WHERE id = ?').get(inbox)).toEqual({ reliability: 'unknown' });
    expect(runtime.events.recent().at(-1)).toMatchObject({ type: 'proposal_decided', decision: 'applied', actor: 'user' });
    // Decided once: a second decision and any later edit are refused.
    expect((await request(app).post(`/api/proposals/${id}/decision`).set(json).send({ decision: 'reject' })).status).toBe(409);
    expect(() => db.prepare("UPDATE change_proposals SET excerpt = 'x' WHERE id = ?").run(id)).toThrow(/decided once/);
  });

  it('marks a proposal stale instead of applying it when the intention changed meanwhile', async () => {
    const { intentionId, inbox } = setup();
    const { result } = await agentProposes(intentionId, inbox);
    const later = rec('Pushing the drill return to next month.', 'high');
    applyIntentionChange(db, {
      intentionId, actor: 'user', reason: 'postponed', expectedStatus: 'active',
      evidence: [{ recordId: later, relation: 'postpones', excerpt: 'Pushing the drill return to next month.' }], transition: { to: 'postponed', basedOn: 0 },
    });
    const app = createApp({ db });
    const res = await request(app).post(`/api/proposals/${result.result!.proposalId}/decision`).set(json).send({ decision: 'approve' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('stale_proposal');
    expect(status(intentionId)).toBe('postponed');
    expect(db.prepare('SELECT status, decided_by FROM change_proposals').get()).toEqual({ status: 'stale', decided_by: 'user' });
  });

  it('marks a proposal stale when the intention changed and came back to the same status', async () => {
    const { intentionId, inbox } = setup();
    const { result } = await agentProposes(intentionId, inbox);
    const away = rec('Pushing the drill return to next month.', 'high');
    const back = rec('Actually returning the drill this week after all.', 'high');
    applyIntentionChange(db, { intentionId, actor: 'user', reason: 'p', expectedStatus: 'active', evidence: [{ recordId: away, relation: 'postpones', excerpt: 'Pushing the drill return to next month.' }], transition: { to: 'postponed', basedOn: 0 } });
    applyIntentionChange(db, { intentionId, actor: 'user', reason: 'r', expectedStatus: 'postponed', evidence: [{ recordId: back, relation: 'reaffirms', excerpt: 'Actually returning the drill this week after all.' }], transition: { to: 'active', basedOn: 0 } });
    expect(status(intentionId)).toBe('active'); // same status as when proposed, but the decision basis changed
    const res = await request(createApp({ db })).post(`/api/proposals/${result.result!.proposalId}/decision`).set(json).send({ decision: 'approve' });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('intention_changed');
    expect(status(intentionId)).toBe('active');
  });

  it('records rejections and refuses unauthorized or malformed decisions', async () => {
    const { intentionId, inbox } = setup();
    const { result } = await agentProposes(intentionId, inbox);
    const id = result.result!.proposalId;
    const app = createApp({ db });
    expect((await request(app).post(`/api/proposals/${id}/decision`).set(json).set('Origin', 'https://evil.example').send({ decision: 'approve' })).status).toBe(403);
    expect((await request(app).post(`/api/proposals/${id}/decision`).set(json).set('Sec-Fetch-Site', 'cross-site').send({ decision: 'approve' })).status).toBe(403);
    expect((await request(app).post(`/api/proposals/${id}/decision`).set(json).send({ decision: 'approve', actor: 'agent' })).status).toBe(422);
    expect((await request(app).post('/api/proposals/prp_missing/decision').set(json).send({ decision: 'approve' })).status).toBe(404);
    expect(status(intentionId)).toBe('active');
    expect((await request(app).post(`/api/proposals/${id}/decision`).set(json).send({ decision: 'reject' })).body).toMatchObject({ status: 'rejected' });
    expect(status(intentionId)).toBe('active');
  });

  it('deduplicates a repeated pending proposal', async () => {
    const { intentionId, inbox } = setup();
    const first = await agentProposes(intentionId, inbox);
    db.prepare("UPDATE record_queue SET status = 'pending', processed_at = NULL WHERE record_id = ?").run(inbox);
    const second = await agentProposes(intentionId, inbox);
    expect(second.result.result!.proposalId).toBe(first.result.result!.proposalId);
    expect(db.prepare('SELECT COUNT(*) AS n FROM change_proposals').get()).toEqual({ n: 1 });
  });
});
