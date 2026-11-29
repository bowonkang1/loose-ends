import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { PublicError } from '../lib/errors.ts';
import { parseInput } from '../services/validation.ts';
import { pageQuery } from './pagination.ts';

// Read-only run history. Run control (cancel / kill switch) is for Phase 5.

const RUN_COLUMNS = `id, trigger, status, outcome, model, provider_mode AS providerMode, started_at AS startedAt,
  finished_at AS finishedAt, summary, error, record_ids_json AS recordIds, usage_json AS usage, cost_usd_estimate AS costUsdEstimate`;

const parseRun = (row: Record<string, unknown>) => ({
  ...row,
  recordIds: JSON.parse(String(row.recordIds)),
  usage: JSON.parse(String(row.usage)),
});

export function agentRouter(ctx: AppContext): Router {
  const { db } = ctx;
  const router = Router();

  router.get('/agent/status', (_req, res) => {
    const runtime = ctx.agent();
    res.json({ configured: runtime !== null, ...(runtime?.status() ?? { enabled: false }) });
  });

  router.get('/agent/runs', (req, res) => {
    const q = parseInput(pageQuery, req.query);
    const items = (db.prepare(`SELECT ${RUN_COLUMNS} FROM agent_runs ORDER BY rowid DESC LIMIT ? OFFSET ?`).all(q.limit, q.offset) as Record<string, unknown>[]).map(parseRun);
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM agent_runs').get() as { n: number };
    res.json({ items, total: n, limit: q.limit, offset: q.offset });
  });

  router.get('/agent/runs/:id', (req, res) => {
    const run = db.prepare(`SELECT ${RUN_COLUMNS} FROM agent_runs WHERE id = ?`).get(req.params.id) as Record<string, unknown> | undefined;
    if (!run) throw new PublicError(404, 'run_not_found', 'Run not found');
    res.json({
      ...parseRun(run),
      records: (
        db
          .prepare(
            `SELECT record_id AS recordId, status, reason, summary, turns, tool_calls AS toolCalls, verification_json AS verification, finished_at AS finishedAt
             FROM agent_run_records WHERE run_id = ? ORDER BY rowid`,
          )
          .all(req.params.id) as Record<string, unknown>[]
      ).map((r) => ({ ...r, verification: r.verification ? JSON.parse(String(r.verification)) : null })),
      toolEvents: (
        db
          .prepare(
            `SELECT tool_name AS tool, status, safety_decision AS decision, record_id AS recordId, duration_ms AS durationMs,
                    input_json AS input, output_json AS output, created_at AS createdAt
             FROM tool_events WHERE agent_run_id = ? ORDER BY rowid`,
          )
          .all(req.params.id) as Record<string, unknown>[]
      ).map((e) => ({ ...e, input: e.input ? JSON.parse(String(e.input)) : null, output: e.output ? JSON.parse(String(e.output)) : null })),
    });
  });

  router.get('/agent/events', (req, res) => {
    const { limit } = parseInput(z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }).strict(), req.query);
    res.json({ events: ctx.agent()?.events.recent(limit) ?? [] });
  });

  return router;
}
