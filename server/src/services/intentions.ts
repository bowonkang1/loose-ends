import { z } from 'zod';
import {
  ACTION_KINDS,
  CONDITION_RELATIONS,
  type ConditionRelation,
  type ConditionStatus,
  EVIDENCE_RELATIONS,
  type EvidenceRelation,
  INTENTION_STATUSES,
  type IntentionStatus,
  type SourceReliability,
  TASK_STATUSES,
} from '../agent/intention-states.ts';
import {
  CONDITION_RELATION_STATUS,
  conditionsAllow,
  type EvidenceBasis,
  mayOverwrite,
  relationJustifies,
  type Verdict,
} from '../agent/lifecycle.ts';
import type { Db } from '../db/connection.ts';
import { newId } from '../db/ids.ts';
import { PublicError } from '../lib/errors.ts';
import { latestUtc } from '../lib/time.ts';
import { evaluateAction } from '../safety/policy.ts';
import { parseInput, utcTimestamp } from './validation.ts';

/*
 * The only sanctioned way to change intention state. Each call runs in one
 * transaction: evidence, condition updates, the transition row, the status
 * update, and task changes either all commit or all roll back. Database
 * triggers back up the key invariants for any code that bypasses this module.
 *
 * Error messages contain IDs and statuses only, never record content.
 */

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

/** Outcomes an agent may only reach on high- or medium-reliability evidence. */
const CONSEQUENTIAL: readonly IntentionStatus[] = ['completed', 'withdrawn', 'superseded'];
const RELIABLE_ENOUGH: readonly SourceReliability[] = ['high', 'medium'];

const evidenceInput = z.object({
  recordId: z.string().min(1),
  relation: z.enum(EVIDENCE_RELATIONS),
  excerpt: z.string().trim().min(1).max(2000),
  confidence: z.number().min(0).max(1).default(0.5),
  conditionId: z.string().min(1).optional(),
});
export type EvidenceInput = z.input<typeof evidenceInput>;

const actor = z.enum(['agent', 'user']);
const reason = z.string().trim().min(1).max(1000);

const createInput = z
  .object({
    title: z.string().trim().min(1).max(500),
    description: z.string().max(5000).optional(),
    dueAt: utcTimestamp.optional(),
    actor,
    reason,
    agentRunId: z.string().min(1).optional(),
    origin: evidenceInput.omit({ relation: true, conditionId: true }).optional(),
    conditions: z.array(z.string().trim().min(1).max(500)).max(10).default([]),
    status: z.enum(['active', 'waiting', 'unknown']).optional(),
  })
  .refine((v) => v.actor !== 'agent' || v.origin, { path: ['origin'] });
export type CreateIntentionInput = z.input<typeof createInput>;

const changeInput = z.object({
  intentionId: z.string().min(1),
  actor,
  reason,
  agentRunId: z.string().min(1).optional(),
  /** Optimistic concurrency guard: the status the caller based its decision on. */
  expectedStatus: z.enum(INTENTION_STATUSES),
  evidence: z.array(evidenceInput).max(20).default([]),
  transition: z
    .object({
      to: z.enum(INTENTION_STATUSES),
      /** Index into `evidence` of the link that justifies the transition. Required for agents. */
      basedOn: z.number().int().min(0).optional(),
      supersededBy: z.string().min(1).optional(),
      postponedUntil: utcTimestamp.optional(),
    })
    .optional(),
  tasks: z
    .object({
      create: z
        .array(
          z.object({
            title: z.string().trim().min(1).max(500),
            detail: z.string().max(5000).optional(),
            actionKind: z.enum(ACTION_KINDS).default('local'),
            purpose: z.enum(['next_step', 'advance_prerequisite']).default('next_step'),
            conditionId: z.string().min(1).optional(),
          }),
        )
        .max(20)
        .default([]),
      update: z.array(z.object({ id: z.string().min(1), status: z.enum(TASK_STATUSES) })).max(20).default([]),
    })
    .default({ create: [], update: [] }),
});
export type IntentionChangeInput = z.input<typeof changeInput>;

export interface IntentionChangeResult {
  transitionId: string | null;
  evidenceIds: string[];
  taskIds: string[];
}

interface StoredEvidence {
  id: string;
  recordId: string;
  relation: EvidenceRelation;
  basis: EvidenceBasis;
  occurredAt: string | null;
}

function assertVerdict(v: Verdict): void {
  if (!v.ok) throw new PublicError(422, v.code, v.reason);
}

const normalize = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * True if the excerpt appears verbatim (modulo whitespace) in the record.
 * This proves the excerpt was quoted, NOT that the claim it makes is true.
 */
export function excerptOccursIn(excerpt: string, content: string): boolean {
  const e = normalize(excerpt);
  return e.length > 0 && normalize(content).includes(e);
}

function insertEvidence(
  db: Db,
  intentionId: string,
  e: z.infer<typeof evidenceInput>,
  agentRunId: string | null,
): StoredEvidence {
  const record = db
    .prepare('SELECT id, content, occurred_at, reliability FROM records WHERE id = ?')
    .get(e.recordId) as { id: string; content: string; occurred_at: string | null; reliability: SourceReliability } | undefined;
  if (!record) throw new PublicError(422, 'record_not_found', `record ${e.recordId} does not exist`);
  if (!excerptOccursIn(e.excerpt, record.content)) {
    throw new PublicError(422, 'excerpt_not_found', `excerpt does not occur in record ${e.recordId}`);
  }

  const isCondition = (CONDITION_RELATIONS as readonly string[]).includes(e.relation);
  if (isCondition !== (e.conditionId !== undefined)) {
    throw new PublicError(422, 'condition_relation_mismatch', 'condition relations require conditionId; others forbid it');
  }
  if (e.conditionId) {
    const owned = db
      .prepare('SELECT 1 FROM intention_conditions WHERE id = ? AND intention_id = ?')
      .get(e.conditionId, intentionId);
    if (!owned) {
      throw new PublicError(422, 'condition_not_owned', `condition ${e.conditionId} does not belong to intention ${intentionId}`);
    }
  }

  const existing = db
    .prepare(
      `SELECT id FROM evidence_links
       WHERE intention_id = ? AND record_id = ? AND relation = ? AND COALESCE(condition_id, '') = COALESCE(?, '')`,
    )
    .get(intentionId, e.recordId, e.relation, e.conditionId ?? null) as { id: string } | undefined;
  const id = existing?.id ?? newId('evidence');
  if (!existing) {
    db.prepare(
      `INSERT INTO evidence_links (id, intention_id, record_id, relation, condition_id, excerpt, confidence, agent_run_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, intentionId, e.recordId, e.relation, e.conditionId ?? null, e.excerpt, e.confidence, agentRunId);
  }

  if (e.conditionId) {
    const status = CONDITION_RELATION_STATUS[e.relation as ConditionRelation];
    db.prepare(
      `UPDATE intention_conditions
       SET status = ?, resolved_at = CASE WHEN ? IN ('met', 'failed') THEN ${NOW} ELSE NULL END, updated_at = ${NOW}
       WHERE id = ?`,
    ).run(status, status, e.conditionId);
  }

  return {
    id,
    recordId: record.id,
    relation: e.relation,
    occurredAt: record.occurred_at,
    basis: { occurredAt: record.occurred_at, reliability: record.reliability },
  };
}

function conditionStatuses(db: Db, intentionId: string): ConditionStatus[] {
  return (
    db.prepare('SELECT status FROM intention_conditions WHERE intention_id = ?').all(intentionId) as {
      status: ConditionStatus;
    }[]
  ).map((r) => r.status);
}

/** The evidence (or user decision) behind the intention's current state. */
function currentBasis(db: Db, intentionId: string): EvidenceBasis | null {
  const row = db
    .prepare(
      `SELECT t.actor, t.created_at, r.occurred_at, r.reliability
       FROM intention_transitions t
       LEFT JOIN evidence_links e ON e.id = t.evidence_link_id
       LEFT JOIN records r ON r.id = e.record_id
       WHERE t.intention_id = ? ORDER BY t.rowid DESC LIMIT 1`,
    )
    .get(intentionId) as
    | { actor: string; created_at: string; occurred_at: string | null; reliability: SourceReliability | null }
    | undefined;
  if (!row) return null;
  if (row.reliability) return { occurredAt: row.occurred_at, reliability: row.reliability };
  if (row.actor === 'user') return { occurredAt: row.created_at, reliability: 'user' };
  return null;
}

/**
 * Advance last_evidence_at to the chronologically latest evidence time, stored
 * in UTC. Compared as instants, not strings, so mixed timezone offsets order
 * correctly; invalid timestamps (including legacy values) are ignored.
 */
function touchLastEvidence(db: Db, intentionId: string, evidence: StoredEvidence[]): void {
  const row = db.prepare('SELECT last_evidence_at FROM intentions WHERE id = ?').get(intentionId) as {
    last_evidence_at: string | null;
  };
  const latest = latestUtc([row.last_evidence_at, ...evidence.map((e) => e.occurredAt)]);
  if (!latest || latest === row.last_evidence_at) return;
  db.prepare(`UPDATE intentions SET last_evidence_at = ?, updated_at = ${NOW} WHERE id = ?`).run(latest, intentionId);
}

export function createIntention(db: Db, raw: CreateIntentionInput): { intentionId: string; conditionIds: string[] } {
  const input = parseInput(createInput, raw);
  const status: IntentionStatus = input.status ?? (input.conditions.length ? 'waiting' : 'active');
  assertVerdict(conditionsAllow(status, input.conditions.map(() => 'unknown' as const)));
  const runId = input.agentRunId ?? null;

  return db.transaction(() => {
    const intentionId = newId('intention');
    db.prepare('INSERT INTO intentions (id, title, description, status, due_at) VALUES (?, ?, ?, ?, ?)').run(
      intentionId,
      input.title,
      input.description ?? null,
      status,
      input.dueAt ?? null,
    );
    const conditionIds = input.conditions.map((description) => {
      const id = newId('condition');
      db.prepare('INSERT INTO intention_conditions (id, intention_id, description) VALUES (?, ?, ?)').run(
        id,
        intentionId,
        description,
      );
      return id;
    });

    let originId: string | null = null;
    if (input.origin) {
      const origin = insertEvidence(db, intentionId, { ...input.origin, relation: 'origin' }, runId);
      originId = origin.id;
      touchLastEvidence(db, intentionId, [origin]);
    }
    db.prepare(
      `INSERT INTO intention_transitions (id, intention_id, from_status, to_status, reason, actor, evidence_link_id, agent_run_id)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?)`,
    ).run(newId('transition'), intentionId, status, input.reason, input.actor, originId, runId);

    return { intentionId, conditionIds };
  })();
}

export function applyIntentionChange(db: Db, raw: IntentionChangeInput): IntentionChangeResult {
  const input = parseInput(changeInput, raw);
  const runId = input.agentRunId ?? null;

  return db.transaction((): IntentionChangeResult => {
    const intention = db.prepare('SELECT id, status FROM intentions WHERE id = ?').get(input.intentionId) as
      | { id: string; status: IntentionStatus }
      | undefined;
    if (!intention) throw new PublicError(404, 'intention_not_found', `intention ${input.intentionId} does not exist`);
    if (intention.status !== input.expectedStatus) {
      throw new PublicError(
        409,
        'stale_state',
        `intention ${intention.id} is '${intention.status}', not '${input.expectedStatus}'`,
      );
    }

    // Evidence is recorded first; recording evidence alone never changes status.
    const evidence = input.evidence.map((e) => insertEvidence(db, intention.id, e, runId));
    touchLastEvidence(db, intention.id, evidence);

    let transitionId: string | null = null;
    const t = input.transition;
    if (t) {
      if (t.to === intention.status) {
        throw new PublicError(422, 'no_status_change', `intention ${intention.id} is already '${t.to}'`);
      }
      assertVerdict(conditionsAllow(t.to, conditionStatuses(db, intention.id)));

      let primary: StoredEvidence | null = null;
      if (t.basedOn !== undefined) {
        primary = evidence[t.basedOn] ?? null;
        if (!primary) throw new PublicError(422, 'invalid_input', 'transition.basedOn is out of range');
      }

      if (input.actor === 'agent') {
        if (!primary) {
          throw new PublicError(422, 'evidence_required', 'agent transitions must cite evidence via transition.basedOn');
        }
        assertVerdict(relationJustifies(primary.relation, t.to));
        // Consequential, hard-to-undo outcomes need a sufficiently reliable source.
        if (CONSEQUENTIAL.includes(t.to) && !RELIABLE_ENOUGH.includes(primary.basis.reliability as SourceReliability)) {
          throw new PublicError(
            422,
            'insufficient_reliability',
            `'${t.to}' needs evidence from a high- or medium-reliability record, not '${primary.basis.reliability}'`,
          );
        }
        if (t.to === 'conflicted') {
          const other = db
            .prepare(
              `SELECT 1 FROM evidence_links
               WHERE intention_id = ? AND record_id <> ? AND relation <> 'mentions' LIMIT 1`,
            )
            .get(intention.id, primary.recordId);
          if (!other) {
            throw new PublicError(422, 'nothing_to_contradict', 'conflicted requires other evidence on the same intention');
          }
        } else {
          assertVerdict(mayOverwrite(currentBasis(db, intention.id), primary.basis));
        }
      }

      if (t.to === 'superseded') {
        if (!t.supersededBy || t.supersededBy === intention.id) {
          throw new PublicError(422, 'superseded_by_required', 'superseded requires a different supersededBy intention');
        }
        if (!db.prepare('SELECT 1 FROM intentions WHERE id = ?').get(t.supersededBy)) {
          throw new PublicError(422, 'intention_not_found', `intention ${t.supersededBy} does not exist`);
        }
      } else if (t.supersededBy) {
        throw new PublicError(422, 'invalid_input', 'supersededBy is only valid for superseded');
      }

      transitionId = newId('transition');
      db.prepare(
        `INSERT INTO intention_transitions (id, intention_id, from_status, to_status, reason, actor, evidence_link_id, agent_run_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(transitionId, intention.id, intention.status, t.to, input.reason, input.actor, primary?.id ?? null, runId);
      db.prepare(
        `UPDATE intentions
         SET status = ?, superseded_by_intention_id = ?, postponed_until = ?, updated_at = ${NOW}
         WHERE id = ?`,
      ).run(
        t.to,
        t.to === 'superseded' ? t.supersededBy : null,
        t.to === 'postponed' ? (t.postponedUntil ?? null) : null,
        intention.id,
      );
    }

    const taskIds: string[] = [];
    const statusNow = (db.prepare('SELECT status FROM intentions WHERE id = ?').get(intention.id) as { status: IntentionStatus }).status;
    for (const task of input.tasks.create) {
      if (task.purpose === 'advance_prerequisite') {
        const condition = task.conditionId
          ? (db.prepare('SELECT status FROM intention_conditions WHERE id = ? AND intention_id = ?').get(task.conditionId, intention.id) as
              | { status: string }
              | undefined)
          : undefined;
        if (!condition) throw new PublicError(422, 'condition_not_owned', 'advance_prerequisite tasks need a condition of this intention');
        if (condition.status !== 'unknown' && condition.status !== 'unmet') {
          throw new PublicError(422, 'prerequisite_resolved', `condition ${task.conditionId} is already ${condition.status}`);
        }
      } else if (task.conditionId) {
        throw new PublicError(422, 'invalid_input', 'only advance_prerequisite tasks reference a condition');
      } else if (input.actor === 'agent' && statusNow === 'waiting') {
        // The intended action can't be taken yet; only work on the prerequisite is allowed.
        throw new PublicError(422, 'prerequisite_not_met', 'a next-step task is premature while the intention is waiting');
      }
      const id = newId('task');
      // Creating a task is a local action; non-local tasks are stored as proposals only.
      db.prepare(
        `INSERT INTO tasks (id, intention_id, title, detail, status, action_kind, requires_approval, purpose, condition_id)
         VALUES (?, ?, ?, ?, 'proposed', ?, ?, ?, ?)`,
      ).run(
        id,
        intention.id,
        task.title,
        task.detail ?? null,
        task.actionKind,
        task.actionKind === 'local' ? 0 : 1,
        task.purpose,
        task.conditionId ?? null,
      );
      taskIds.push(id);
    }
    for (const change of input.tasks.update) {
      const task = db
        .prepare('SELECT id, action_kind FROM tasks WHERE id = ? AND intention_id = ?')
        .get(change.id, intention.id) as { id: string; action_kind: (typeof ACTION_KINDS)[number] } | undefined;
      if (!task) throw new PublicError(422, 'task_not_owned', `task ${change.id} does not belong to intention ${intention.id}`);
      if (change.status === 'in_progress' || change.status === 'done') {
        const decision = evaluateAction(task.action_kind);
        if (!decision.allowed) throw new PublicError(403, 'action_blocked', decision.reason);
      }
      db.prepare(`UPDATE tasks SET status = ?, updated_at = ${NOW} WHERE id = ?`).run(change.status, task.id);
      taskIds.push(task.id);
    }

    return { transitionId, evidenceIds: evidence.map((e) => e.id), taskIds };
  })();
}
