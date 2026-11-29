import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compareChronology, mayOverwrite } from '../src/agent/lifecycle.ts';
import type { Db } from '../src/db/connection.ts';
import { applyIntentionChange, createIntention, excerptOccursIn } from '../src/services/intentions.ts';
import { addRecord, count, freshDb, statusOf } from './helpers.ts';

let db: Db;
beforeEach(() => {
  db = freshDb();
});
afterEach(() => db.close());

const conditionStatus = (id: string) =>
  (db.prepare('SELECT status FROM intention_conditions WHERE id = ?').get(id) as { status: string }).status;

/** Synthetic scenario: "If the grant is approved, I'll hire a part-time assistant." */
function conditionalIntention(conditions = ['grant is approved']) {
  const origin = addRecord(db, "If the grant is approved, I'll hire a part-time assistant in April.", {
    occurredAt: '2026-03-01T09:00:00Z',
  });
  const created = createIntention(db, {
    title: 'Hire a part-time assistant',
    actor: 'agent',
    reason: 'Conditional plan stated in email',
    origin: { recordId: origin, excerpt: "I'll hire a part-time assistant" },
    conditions,
  });
  return { ...created, origin };
}

describe('conditional intentions', () => {
  it('starts waiting, with the prerequisite unknown rather than unmet', () => {
    const { intentionId, conditionIds } = conditionalIntention();
    expect(statusOf(db, intentionId)).toBe('waiting');
    expect(conditionStatus(conditionIds[0]!)).toBe('unknown');
    expect(db.prepare('SELECT from_status, to_status, actor FROM intention_transitions').get()).toEqual({
      from_status: null,
      to_status: 'waiting',
      actor: 'agent',
    });
  });

  it('distinguishes a satisfied prerequisite (ready) from a completed action', () => {
    const { intentionId, conditionIds } = conditionalIntention();
    const approval = addRecord(db, 'Great news: the grant is approved!', { occurredAt: '2026-03-10T09:00:00Z' });

    applyIntentionChange(db, {
      intentionId,
      actor: 'agent',
      reason: 'Grant approval email',
      expectedStatus: 'waiting',
      evidence: [{ recordId: approval, relation: 'condition_met', excerpt: 'the grant is approved', conditionId: conditionIds[0] }],
      transition: { to: 'ready', basedOn: 0 },
    });
    expect(statusOf(db, intentionId)).toBe('ready');
    expect(conditionStatus(conditionIds[0]!)).toBe('met');

    // condition_met must never justify completed.
    expect(() =>
      applyIntentionChange(db, {
        intentionId,
        actor: 'agent',
        reason: 'wrongly treating approval as completion',
        expectedStatus: 'ready',
        evidence: [{ recordId: approval, relation: 'condition_met', excerpt: 'the grant is approved', conditionId: conditionIds[0] }],
        transition: { to: 'completed', basedOn: 0 },
      }),
    ).toThrow(/cannot justify status 'completed'/);
    expect(statusOf(db, intentionId)).toBe('ready');

    const hired = addRecord(db, 'Signed the contract with our new part-time assistant today.', {
      occurredAt: '2026-04-15T09:00:00Z',
      reliability: 'high',
    });
    applyIntentionChange(db, {
      intentionId,
      actor: 'agent',
      reason: 'Contract signed',
      expectedStatus: 'ready',
      evidence: [{ recordId: hired, relation: 'completes', excerpt: 'Signed the contract' }],
      transition: { to: 'completed', basedOn: 0 },
    });
    expect(statusOf(db, intentionId)).toBe('completed');
  });

  it('stays waiting until every prerequisite is met', () => {
    const { intentionId, conditionIds } = conditionalIntention(['grant is approved', 'office space is found']);
    const approval = addRecord(db, 'The grant is approved.', { occurredAt: '2026-03-10T09:00:00Z' });
    applyIntentionChange(db, {
      intentionId,
      actor: 'agent',
      reason: 'first condition met',
      expectedStatus: 'waiting',
      evidence: [{ recordId: approval, relation: 'condition_met', excerpt: 'The grant is approved', conditionId: conditionIds[0] }],
    });
    expect(statusOf(db, intentionId)).toBe('waiting');
    expect(() =>
      applyIntentionChange(db, {
        intentionId,
        actor: 'agent',
        reason: 'premature',
        expectedStatus: 'waiting',
        evidence: [{ recordId: approval, relation: 'condition_met', excerpt: 'The grant is approved', conditionId: conditionIds[0] }],
        transition: { to: 'ready', basedOn: 0 },
      }),
    ).toThrow(/requires every condition to be met/);
  });

  it("rejects 'active' while prerequisites are unresolved, and lets a failed prerequisite justify only 'unknown'", () => {
    const rec = addRecord(db, 'If it stops raining we will repaint the fence.');
    expect(() =>
      createIntention(db, {
        title: 'Repaint fence',
        actor: 'agent',
        reason: 'r',
        origin: { recordId: rec, excerpt: 'we will repaint the fence' },
        conditions: ['it stops raining'],
        status: 'active',
      }),
    ).toThrow(/use 'waiting'/);

    const { intentionId, conditionIds } = conditionalIntention();
    const rejected = addRecord(db, 'Unfortunately the grant was not approved.', { occurredAt: '2026-03-12T09:00:00Z' });
    const ev = [{ recordId: rejected, relation: 'condition_failed' as const, excerpt: 'the grant was not approved', conditionId: conditionIds[0] }];
    expect(() =>
      applyIntentionChange(db, { intentionId, actor: 'agent', reason: 'r', expectedStatus: 'waiting', evidence: ev, transition: { to: 'withdrawn', basedOn: 0 } }),
    ).toThrow(/cannot justify status 'withdrawn'/);
    applyIntentionChange(db, { intentionId, actor: 'agent', reason: 'prerequisite failed', expectedStatus: 'waiting', evidence: ev, transition: { to: 'unknown', basedOn: 0 } });
    expect(statusOf(db, intentionId)).toBe('unknown');
    expect(conditionStatus(conditionIds[0]!)).toBe('failed');
  });
});

describe('missing evidence', () => {
  it('rejects an agent transition that cites no evidence, leaving no trace', () => {
    const { intentionId } = conditionalIntention([]);
    const before = count(db, 'intention_transitions');
    expect(() =>
      applyIntentionChange(db, { intentionId, actor: 'agent', reason: 'it has been a while', expectedStatus: 'active', transition: { to: 'completed' } }),
    ).toThrow(/must cite evidence/);
    expect(statusOf(db, intentionId)).toBe('active');
    expect(count(db, 'intention_transitions')).toBe(before);
  });

  it('records a mere mention without changing the established state', () => {
    const { intentionId } = conditionalIntention([]);
    const mention = addRecord(db, 'Talked about the assistant idea at lunch.', { occurredAt: '2026-05-01T12:00:00Z' });
    const ev = [{ recordId: mention, relation: 'mentions' as const, excerpt: 'the assistant idea' }];

    applyIntentionChange(db, { intentionId, actor: 'agent', reason: 'mentioned', expectedStatus: 'active', evidence: ev });
    expect(statusOf(db, intentionId)).toBe('active');
    expect(count(db, 'evidence_links')).toBe(2);

    for (const to of ['completed', 'unknown', 'withdrawn'] as const) {
      expect(() =>
        applyIntentionChange(db, { intentionId, actor: 'agent', reason: 'r', expectedStatus: 'active', evidence: ev, transition: { to, basedOn: 0 } }),
      ).toThrow(/'mentions' evidence cannot justify/);
    }
    expect(statusOf(db, intentionId)).toBe('active');
  });

  it('lets a user change status without a record, but still requires a reason', () => {
    const { intentionId } = conditionalIntention([]);
    applyIntentionChange(db, { intentionId, actor: 'user', reason: 'Decided against it', expectedStatus: 'active', transition: { to: 'withdrawn' } });
    expect(statusOf(db, intentionId)).toBe('withdrawn');
    expect(() =>
      applyIntentionChange(db, { intentionId, actor: 'user', reason: '  ', expectedStatus: 'withdrawn', transition: { to: 'active' } }),
    ).toThrow(/Invalid input at: reason/);
  });
});

describe('conflicting evidence', () => {
  function completedIntention() {
    const { intentionId } = conditionalIntention([]);
    const done = addRecord(db, 'Signed the contract with the assistant.', { occurredAt: '2026-04-15T09:00:00Z', reliability: 'high' });
    applyIntentionChange(db, {
      intentionId, actor: 'agent', reason: 'done', expectedStatus: 'active',
      evidence: [{ recordId: done, relation: 'completes', excerpt: 'Signed the contract' }],
      transition: { to: 'completed', basedOn: 0 },
    });
    return intentionId;
  }

  it('does not let older evidence overwrite a newer state, but lets it flag a conflict', () => {
    const intentionId = completedIntention();
    const older = addRecord(db, 'Still need to hire the assistant.', { occurredAt: '2026-04-01T09:00:00Z', reliability: 'high' });
    expect(() =>
      applyIntentionChange(db, {
        intentionId, actor: 'agent', reason: 'r', expectedStatus: 'completed',
        evidence: [{ recordId: older, relation: 'reaffirms', excerpt: 'Still need to hire' }],
        transition: { to: 'active', basedOn: 0 },
      }),
    ).toThrow(/older than the evidence/);
    expect(statusOf(db, intentionId)).toBe('completed');

    applyIntentionChange(db, {
      intentionId, actor: 'agent', reason: 'records disagree', expectedStatus: 'completed',
      evidence: [{ recordId: older, relation: 'contradicts', excerpt: 'Still need to hire' }],
      transition: { to: 'conflicted', basedOn: 0 },
    });
    expect(statusOf(db, intentionId)).toBe('conflicted');
  });

  it('does not let a less reliable source overwrite when chronology cannot decide', () => {
    const intentionId = completedIntention();
    const rumor = addRecord(db, 'Heard they never hired anyone.', { occurredAt: '2026-04-15T09:00:00Z', reliability: 'medium' });
    expect(() =>
      applyIntentionChange(db, {
        intentionId, actor: 'agent', reason: 'r', expectedStatus: 'completed',
        evidence: [{ recordId: rumor, relation: 'withdraws', excerpt: 'never hired anyone' }],
        transition: { to: 'withdrawn', basedOn: 0 },
      }),
    ).toThrow(/less reliable/);
  });

  it('requires something on the same intention to contradict', () => {
    const { intentionId, origin } = conditionalIntention([]);
    expect(() =>
      applyIntentionChange(db, {
        intentionId, actor: 'agent', reason: 'r', expectedStatus: 'active',
        evidence: [{ recordId: origin, relation: 'contradicts', excerpt: 'If the grant is approved' }],
        transition: { to: 'conflicted', basedOn: 0 },
      }),
    ).toThrow(/other evidence on the same intention/);
  });

  it('orders evidence by time, then by reliability, with user decisions outranking ties', () => {
    const at = (occurredAt: string | null, reliability: 'high' | 'low' | 'unknown' | 'user') => ({ occurredAt, reliability });
    expect(compareChronology(at('2026-01-01T00:00:00Z', 'low'), at('2026-02-01T00:00:00Z', 'low'))).toBe('newer');
    expect(compareChronology(at(null, 'low'), at('2026-02-01T00:00:00Z', 'low'))).toBe('unknown');
    expect(mayOverwrite(at('2026-01-01T00:00:00Z', 'high'), at('2026-02-01T00:00:00Z', 'low')).ok).toBe(true);
    expect(mayOverwrite(at(null, 'high'), at(null, 'low')).ok).toBe(false);
    expect(mayOverwrite(at('2026-01-01T00:00:00Z', 'user'), at('2026-01-01T00:00:00Z', 'high')).ok).toBe(false);
  });
});

describe('evidence ownership and excerpts', () => {
  it("rejects evidence that cites another intention's condition", () => {
    const a = conditionalIntention(['grant is approved']);
    const b = conditionalIntention(['visa arrives']);
    const rec = addRecord(db, 'The grant is approved.');
    expect(() =>
      applyIntentionChange(db, {
        intentionId: b.intentionId, actor: 'agent', reason: 'r', expectedStatus: 'waiting',
        evidence: [{ recordId: rec, relation: 'condition_met', excerpt: 'The grant is approved', conditionId: a.conditionIds[0] }],
      }),
    ).toThrow(/does not belong to intention/);
    expect(conditionStatus(a.conditionIds[0]!)).toBe('unknown');
  });

  it('rejects excerpts that do not occur in the cited record (whitespace-insensitive)', () => {
    const { intentionId } = conditionalIntention([]);
    const rec = addRecord(db, 'We  finally\nbooked the venue.');
    expect(excerptOccursIn('finally booked the venue', 'We  finally\nbooked the venue.')).toBe(true);
    expect(() =>
      applyIntentionChange(db, {
        intentionId, actor: 'agent', reason: 'r', expectedStatus: 'active',
        evidence: [{ recordId: rec, relation: 'mentions', excerpt: 'booked the caterer' }],
      }),
    ).toThrow(/excerpt does not occur in record/);
  });
});

describe('transactions', () => {
  it('rolls back evidence, condition updates, transition and status when a later step fails', () => {
    const { intentionId, conditionIds } = conditionalIntention();
    const approval = addRecord(db, 'The grant is approved.', { occurredAt: '2026-03-10T09:00:00Z' });
    const before = { evidence: count(db, 'evidence_links'), transitions: count(db, 'intention_transitions'), tasks: count(db, 'tasks') };

    expect(() =>
      applyIntentionChange(db, {
        intentionId, actor: 'agent', reason: 'r', expectedStatus: 'waiting',
        evidence: [{ recordId: approval, relation: 'condition_met', excerpt: 'The grant is approved', conditionId: conditionIds[0] }],
        transition: { to: 'ready', basedOn: 0 },
        tasks: { create: [{ title: 'Draft job posting' }], update: [{ id: 'tsk_missing', status: 'done' }] },
      }),
    ).toThrow(/does not belong to intention/);

    expect(statusOf(db, intentionId)).toBe('waiting');
    expect(conditionStatus(conditionIds[0]!)).toBe('unknown');
    expect({ evidence: count(db, 'evidence_links'), transitions: count(db, 'intention_transitions'), tasks: count(db, 'tasks') }).toEqual(before);
  });

  it('rejects a change based on a stale view of the status', () => {
    const { intentionId } = conditionalIntention([]);
    expect(() =>
      applyIntentionChange(db, { intentionId, actor: 'user', reason: 'r', expectedStatus: 'waiting', transition: { to: 'withdrawn' } }),
    ).toThrow(/is 'active', not 'waiting'/);
  });
});
