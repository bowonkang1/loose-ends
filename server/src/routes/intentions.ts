import { Router } from 'express';
import { z } from 'zod';
import { INTENTION_STATUSES, TASK_STATUSES } from '../agent/intention-states.ts';
import type { AppContext } from '../context.ts';
import { PublicError } from '../lib/errors.ts';
import { parseInput } from '../services/validation.ts';
import { pageQuery } from './pagination.ts';

// Read-only views. Intention state changes only through services/intentions.ts.

const INTENTION_COLUMNS = `id, title, description, status, confidence, due_at AS dueAt, postponed_until AS postponedUntil,
  superseded_by_intention_id AS supersededBy, last_evidence_at AS lastEvidenceAt, created_at AS createdAt, updated_at AS updatedAt`;
const TASK_COLUMNS = `id, intention_id AS intentionId, title, detail, status, action_kind AS actionKind,
  requires_approval AS requiresApproval, approved_at AS approvedAt, created_at AS createdAt, updated_at AS updatedAt`;

export function intentionsRouter({ db }: AppContext): Router {
  const router = Router();

  router.get('/intentions', (req, res) => {
    const q = parseInput(pageQuery.extend({ status: z.enum(INTENTION_STATUSES).optional() }), req.query);
    const where = q.status ? 'WHERE status = @status' : '';
    const items = db.prepare(`SELECT ${INTENTION_COLUMNS} FROM intentions ${where} ORDER BY rowid DESC LIMIT @limit OFFSET @offset`).all(q);
    const { n } = db.prepare(`SELECT COUNT(*) AS n FROM intentions ${where}`).get(q) as { n: number };
    res.json({ items, total: n, limit: q.limit, offset: q.offset });
  });

  router.get('/intentions/:id', (req, res) => {
    const id = req.params.id;
    const intention = db.prepare(`SELECT ${INTENTION_COLUMNS} FROM intentions WHERE id = ?`).get(id);
    if (!intention) throw new PublicError(404, 'intention_not_found', 'Intention not found');
    res.json({
      ...intention,
      conditions: db
        .prepare(`SELECT id, description, status, resolved_at AS resolvedAt FROM intention_conditions WHERE intention_id = ? ORDER BY rowid`)
        .all(id),
      evidence: db
        .prepare(
          `SELECT id, record_id AS recordId, relation, condition_id AS conditionId, excerpt, confidence, created_at AS createdAt
           FROM evidence_links WHERE intention_id = ? ORDER BY rowid`,
        )
        .all(id),
      transitions: db
        .prepare(
          `SELECT id, from_status AS fromStatus, to_status AS toStatus, reason, actor, evidence_link_id AS evidenceLinkId,
                  agent_run_id AS agentRunId, created_at AS createdAt
           FROM intention_transitions WHERE intention_id = ? ORDER BY rowid`,
        )
        .all(id),
      tasks: db.prepare(`SELECT ${TASK_COLUMNS} FROM tasks WHERE intention_id = ? ORDER BY rowid`).all(id),
    });
  });

  router.get('/tasks', (req, res) => {
    const q = parseInput(
      pageQuery.extend({ status: z.enum(TASK_STATUSES).optional(), intentionId: z.string().min(1).max(100).optional() }),
      req.query,
    );
    const filters = [q.status ? 'status = @status' : null, q.intentionId ? 'intention_id = @intentionId' : null].filter(Boolean);
    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    const items = db.prepare(`SELECT ${TASK_COLUMNS} FROM tasks ${where} ORDER BY rowid DESC LIMIT @limit OFFSET @offset`).all(q);
    const { n } = db.prepare(`SELECT COUNT(*) AS n FROM tasks ${where}`).get(q) as { n: number };
    res.json({ items, total: n, limit: q.limit, offset: q.offset });
  });

  return router;
}
