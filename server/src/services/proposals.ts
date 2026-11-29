import type { Db } from '../db/connection.ts';
import { newId } from '../db/ids.ts';
import type { EvidenceRelation, IntentionStatus } from '../agent/intention-states.ts';
import { PublicError } from '../lib/errors.ts';
import { applyIntentionChange, excerptOccursIn } from './intentions.ts';

/*
 * User-reviewable change proposals (Phase 5.4). When the only evidence for a
 * consequential outcome (completed / withdrawn / superseded) comes from a
 * record whose reliability is unknown, the agent may not apply the change; it
 * may PROPOSE it. Only the user can decide, through the API (actor 'user'):
 * there is no agent tool that decides proposals.
 *
 * Approval re-validates everything against the current state and applies the
 * change as a user transition. The record's reliability is never changed: the
 * user's decision, not the source, is the basis of the transition.
 */

export const PROPOSAL_TARGETS = { completed: 'completes', withdrawn: 'withdraws', superseded: 'supersedes' } as const satisfies Partial<
  Record<IntentionStatus, EvidenceRelation>
>;
export type ProposalTarget = keyof typeof PROPOSAL_TARGETS;

export interface ProposalRow {
  id: string;
  intentionId: string;
  agentRunId: string | null;
  recordId: string;
  fromStatus: IntentionStatus;
  toStatus: ProposalTarget;
  relation: EvidenceRelation;
  excerpt: string;
  rationale: string;
  supersededBy: string | null;
  basedOnTransitionId: string | null;
  status: 'pending' | 'applied' | 'rejected' | 'stale';
  createdAt: string;
  decidedAt: string | null;
  decidedBy: 'user' | null;
  decisionNote: string | null;
  appliedTransitionId: string | null;
}

const COLUMNS = `id, intention_id AS intentionId, agent_run_id AS agentRunId, record_id AS recordId, from_status AS fromStatus,
  to_status AS toStatus, relation, excerpt, rationale, superseded_by AS supersededBy, based_on_transition_id AS basedOnTransitionId,
  status, created_at AS createdAt, decided_at AS decidedAt, decided_by AS decidedBy, decision_note AS decisionNote,
  applied_transition_id AS appliedTransitionId`;

const latestTransitionId = (db: Db, intentionId: string) =>
  (db.prepare('SELECT id FROM intention_transitions WHERE intention_id = ? ORDER BY rowid DESC LIMIT 1').get(intentionId) as { id: string } | undefined)?.id ?? null;

export function getProposal(db: Db, id: string): ProposalRow | null {
  return (db.prepare(`SELECT ${COLUMNS} FROM change_proposals WHERE id = ?`).get(id) as ProposalRow | undefined) ?? null;
}

export function listProposals(db: Db, opts: { status?: ProposalRow['status']; limit: number; offset: number }) {
  const where = opts.status ? 'WHERE status = ?' : '';
  const args = opts.status ? [opts.status] : [];
  return {
    items: db.prepare(`SELECT ${COLUMNS} FROM change_proposals ${where} ORDER BY rowid DESC LIMIT ? OFFSET ?`).all(...args, opts.limit, opts.offset) as ProposalRow[],
    total: (db.prepare(`SELECT COUNT(*) AS n FROM change_proposals ${where}`).get(...args) as { n: number }).n,
  };
}

/** Record a proposal (agent side). Changes nothing else. Duplicate pending proposals are returned, not repeated. */
export function createProposal(
  db: Db,
  input: { intentionId: string; agentRunId: string | null; recordId: string; expectedStatus: IntentionStatus; toStatus: ProposalTarget; excerpt: string; rationale: string; supersededBy?: string },
): { proposalId: string; deduplicated: boolean } {
  return db
    .transaction(() => {
      const intention = db.prepare('SELECT status FROM intentions WHERE id = ?').get(input.intentionId) as { status: IntentionStatus } | undefined;
      if (!intention) throw new PublicError(404, 'intention_not_found', `intention ${input.intentionId} does not exist`);
      if (intention.status !== input.expectedStatus) throw new PublicError(409, 'stale_state', `intention is '${intention.status}', not '${input.expectedStatus}'`);
      if (intention.status === input.toStatus) throw new PublicError(422, 'no_status_change', `intention is already '${input.toStatus}'`);
      const record = db.prepare('SELECT content FROM records WHERE id = ?').get(input.recordId) as { content: string } | undefined;
      if (!record) throw new PublicError(422, 'record_not_found', `record ${input.recordId} does not exist`);
      if (!excerptOccursIn(input.excerpt, record.content)) throw new PublicError(422, 'excerpt_not_found', 'excerpt does not occur in the record');
      if ((input.toStatus === 'superseded') !== Boolean(input.supersededBy)) {
        throw new PublicError(422, 'superseded_by_required', 'supersededBy is required for superseded, and only for it');
      }
      if (input.supersededBy && (input.supersededBy === input.intentionId || !db.prepare('SELECT 1 FROM intentions WHERE id = ?').get(input.supersededBy))) {
        throw new PublicError(422, 'intention_not_found', 'supersededBy must be a different existing intention');
      }
      const existing = db
        .prepare(`SELECT id FROM change_proposals WHERE intention_id = ? AND record_id = ? AND to_status = ? AND status = 'pending'`)
        .get(input.intentionId, input.recordId, input.toStatus) as { id: string } | undefined;
      if (existing) return { proposalId: existing.id, deduplicated: true };
      const proposalId = newId('proposal');
      db.prepare(
        `INSERT INTO change_proposals (id, intention_id, agent_run_id, record_id, from_status, to_status, relation, excerpt, rationale, superseded_by, based_on_transition_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        proposalId, input.intentionId, input.agentRunId, input.recordId, intention.status, input.toStatus, PROPOSAL_TARGETS[input.toStatus],
        input.excerpt, input.rationale, input.supersededBy ?? null, latestTransitionId(db, input.intentionId),
      );
      return { proposalId, deduplicated: false };
    })
    .immediate();
}

export type DecisionResult = { status: 'applied' | 'rejected' | 'stale'; transitionId: string | null; staleReason?: string };

/**
 * The user's explicit decision. Approval re-validates the proposal against the
 * current state: a changed intention (status or newer transition), a missing
 * record or excerpt, or a change the lifecycle no longer allows makes the
 * proposal stale instead of applying it.
 */
export function decideProposal(db: Db, id: string, input: { decision: 'approve' | 'reject'; note?: string }): DecisionResult {
  const decide = (status: DecisionResult['status'], note: string | null, transitionId: string | null = null) =>
    db
      .prepare(
        `UPDATE change_proposals SET status = ?, decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), decided_by = 'user', decision_note = ?, applied_transition_id = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(status, note, transitionId, id);

  return db
    .transaction((): DecisionResult => {
      const p = getProposal(db, id);
      if (!p) throw new PublicError(404, 'proposal_not_found', 'Proposal not found');
      if (p.status !== 'pending') throw new PublicError(409, 'already_decided', `proposal is already ${p.status}`);
      const note = input.note?.trim().slice(0, 1000) || null;
      if (input.decision === 'reject') {
        decide('rejected', note);
        return { status: 'rejected', transitionId: null };
      }
      const intention = db.prepare('SELECT status FROM intentions WHERE id = ?').get(p.intentionId) as { status: IntentionStatus } | undefined;
      const record = db.prepare('SELECT content FROM records WHERE id = ?').get(p.recordId) as { content: string } | undefined;
      const staleReason = !intention
        ? 'intention_missing'
        : intention.status !== p.fromStatus
          ? 'status_changed'
          : latestTransitionId(db, p.intentionId) !== p.basedOnTransitionId
            ? 'intention_changed'
            : !record || !excerptOccursIn(p.excerpt, record.content)
              ? 'evidence_missing'
              : null;
      if (staleReason) {
        decide('stale', `${staleReason}${note ? `: ${note}` : ''}`);
        return { status: 'stale', transitionId: null, staleReason };
      }
      try {
        const result = applyIntentionChange(db, {
          intentionId: p.intentionId,
          actor: 'user',
          reason: `user approved proposal ${p.id}: ${p.rationale}`.slice(0, 1000),
          expectedStatus: p.fromStatus,
          evidence: [{ recordId: p.recordId, relation: p.relation, excerpt: p.excerpt }],
          transition: { to: p.toStatus, basedOn: 0, ...(p.supersededBy ? { supersededBy: p.supersededBy } : {}) },
        });
        decide('applied', note, result.transitionId);
        return { status: 'applied', transitionId: result.transitionId };
      } catch (err) {
        if (!(err instanceof PublicError)) throw err;
        decide('stale', `not_applicable:${err.code}`);
        return { status: 'stale', transitionId: null, staleReason: err.code };
      }
    })
    .immediate();
}
