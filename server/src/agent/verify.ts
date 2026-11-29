import type { Db } from '../db/connection.ts';
import { excerptOccursIn } from '../services/intentions.ts';
import { contentHash } from '../services/records.ts';
import type { ConditionStatus, IntentionStatus } from './intention-states.ts';
import { conditionsAllow } from './lifecycle.ts';

/*
 * Deterministic postconditions, checked by the runtime after every record
 * regardless of what the model claims (the verify_result tool runs the same
 * checks so the model can see them). A record is acknowledged only if all pass.
 */

export type Mutation =
  | { kind: 'intention_created'; intentionId: string }
  | { kind: 'intention_changed'; intentionId: string; transitionId: string | null; evidenceIds: string[]; taskIds: string[]; status: IntentionStatus }
  | { kind: 'task_created'; intentionId: string; taskId: string }
  | { kind: 'task_resolved'; intentionId: string; taskId: string; status: 'done' | 'cancelled' }
  | { kind: 'proposal_created'; intentionId: string; proposalId: string };

export interface VerificationCheck {
  check: string;
  ok: boolean;
  detail?: string;
}

export interface Verification {
  ok: boolean;
  checks: VerificationCheck[];
}

const CLOSED: readonly string[] = ['completed', 'withdrawn', 'superseded'];
const OPEN_TASK = `status IN ('proposed', 'pending', 'in_progress')`;

const CHECKS = ['persisted', 'evidence_excerpts', 'transition_evidence', 'intentions_consistent', 'ready_next_action', 'records_unchanged', 'local_actions_only'] as const;
type CheckName = (typeof CHECKS)[number];

export function verifyOutcome(
  db: Db,
  opts: { runId: string; mutations: readonly Mutation[]; readHashes: ReadonlyMap<string, string> },
): Verification {
  const failures: { check: CheckName; detail: string }[] = [];
  const fail = (check: CheckName, detail: string) => failures.push({ check, detail });
  const exists = (table: string, id: string) => Boolean(db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id));

  // 1. Everything the gateway reported as done is actually stored.
  for (const m of opts.mutations) {
    if (!exists('intentions', m.intentionId)) fail('persisted', `intention ${m.intentionId} missing`);
    if (m.kind === 'intention_changed') {
      if (m.transitionId && !exists('intention_transitions', m.transitionId)) fail('persisted', `transition ${m.transitionId} missing`);
      for (const id of m.evidenceIds) if (!exists('evidence_links', id)) fail('persisted', `evidence ${id} missing`);
      for (const id of m.taskIds) if (!exists('tasks', id)) fail('persisted', `task ${id} missing`);
    }
    if (m.kind === 'proposal_created') {
      // A proposal is a request to the user: it exists, awaits (or received) a user decision, and decided nothing itself.
      const p = db.prepare('SELECT status, decided_by FROM change_proposals WHERE id = ?').get(m.proposalId) as { status: string; decided_by: string | null } | undefined;
      if (!p) fail('persisted', `proposal ${m.proposalId} missing`);
      else if (p.status !== 'pending' && p.decided_by !== 'user') fail('persisted', `proposal ${m.proposalId} decided without the user`);
    }
    if (m.kind === 'task_created' || m.kind === 'task_resolved') {
      const task = db.prepare('SELECT status, action_kind FROM tasks WHERE id = ?').get(m.taskId) as
        | { status: string; action_kind: string }
        | undefined;
      if (!task) fail('persisted', `task ${m.taskId} missing`);
      else if (m.kind === 'task_resolved' && task.status !== m.status) fail('persisted', `task ${m.taskId} is ${task.status}`);
      else if (m.kind === 'task_created' && task.action_kind !== 'local') fail('local_actions_only', `task ${m.taskId} is not local`);
    }
  }

  // 2. Evidence written in this run is backed by a real record containing the excerpt,
  //    and every agent transition in this run cites evidence of its own intention.
  const evidence = db
    .prepare('SELECT e.excerpt, r.content FROM evidence_links e JOIN records r ON r.id = e.record_id WHERE e.agent_run_id = ?')
    .all(opts.runId) as { excerpt: string | null; content: string }[];
  const badExcerpts = evidence.filter((e) => !e.excerpt || !excerptOccursIn(e.excerpt, e.content)).length;
  if (badExcerpts) fail('evidence_excerpts', `${badExcerpts} evidence link(s) without a matching excerpt`);

  const unbacked = db
    .prepare(
      `SELECT COUNT(*) AS n FROM intention_transitions t
       LEFT JOIN evidence_links e ON e.id = t.evidence_link_id AND e.intention_id = t.intention_id
       WHERE t.agent_run_id = ? AND t.actor = 'agent' AND e.id IS NULL`,
    )
    .get(opts.runId) as { n: number };
  if (unbacked.n) fail('transition_evidence', `${unbacked.n} transition(s) without evidence of the same intention`);

  // 3. Touched intentions are internally consistent.
  for (const id of new Set(opts.mutations.map((m) => m.intentionId))) {
    const row = db.prepare('SELECT status FROM intentions WHERE id = ?').get(id) as { status: IntentionStatus } | undefined;
    if (!row) continue;
    const open = (db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE intention_id = ? AND ${OPEN_TASK}`).get(id) as { n: number }).n;
    if (open > 1) fail('intentions_consistent', `intention ${id} has ${open} open tasks`);
    if (CLOSED.includes(row.status) && open > 0) fail('intentions_consistent', `intention ${id} is ${row.status} but has open tasks`);
    if (row.status === 'waiting') {
      const premature = (db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE intention_id = ? AND purpose = 'next_step' AND ${OPEN_TASK}`).get(id) as { n: number }).n;
      if (premature) fail('intentions_consistent', `intention ${id} is waiting but has a next-step task`);
    }
    if (row.status === 'waiting' || row.status === 'ready' || row.status === 'active') {
      const conditions = (db.prepare('SELECT status FROM intention_conditions WHERE intention_id = ?').all(id) as { status: ConditionStatus }[]).map(
        (c) => c.status,
      );
      const verdict = conditionsAllow(row.status, conditions);
      if (!verdict.ok) fail('intentions_consistent', `intention ${id}: ${verdict.reason}`);
    }
  }

  // 3b. Every agent transition to ready in this run ends with a next-step task, or a recorded
  //     decision that the records support no concrete next action.
  const readyTransitions = db
    .prepare(`SELECT intention_id, reason FROM intention_transitions WHERE agent_run_id = ? AND actor = 'agent' AND to_status = 'ready'`)
    .all(opts.runId) as { intention_id: string; reason: string }[];
  for (const t of readyTransitions) {
    const hasTask = db.prepare(`SELECT 1 FROM tasks WHERE intention_id = ? AND purpose = 'next_step'`).get(t.intention_id);
    if (!hasTask && !t.reason.includes('[no concrete next action:')) {
      fail('ready_next_action', `intention ${t.intention_id} became ready without a next-step task or a no-next-action decision`);
    }
  }

  // 4. Original records read during the run are unchanged.
  for (const [recordId, hash] of opts.readHashes) {
    const row = db.prepare('SELECT content, content_hash FROM records WHERE id = ?').get(recordId) as
      | { content: string; content_hash: string }
      | undefined;
    if (!row || row.content_hash !== hash || contentHash(row.content) !== hash) fail('records_unchanged', `record ${recordId} changed or missing`);
  }

  const checks: VerificationCheck[] = CHECKS.map((check) => {
    const found = failures.filter((f) => f.check === check);
    return found.length ? { check, ok: false, detail: found.map((f) => f.detail).join('; ') } : { check, ok: true };
  });
  return { ok: failures.length === 0, checks };
}
