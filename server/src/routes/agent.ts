import { Router } from 'express';
import { z } from 'zod';
import { readControl, writeControl } from '../agent/control.ts';
import { type AgentEvent, auditEvents } from '../agent/events.ts';
import type { AppContext } from '../context.ts';
import { PublicError } from '../lib/errors.ts';
import { queueCounts } from '../services/queue.ts';
import { parseInput } from '../services/validation.ts';
import { pageQuery } from './pagination.ts';

/*
 * Agent monitoring and execution control. Reads are content-free except the
 * run detail's tool_events, which hold the (private, local) tool arguments.
 * Control endpoints are mutations, so the Host allowlist and the cross-site /
 * Origin / JSON guards apply; the server binds to loopback only.
 */

const RUN_COLUMNS = `id, trigger, status, outcome, stop_reason AS stopReason, model, provider_mode AS providerMode, started_at AS startedAt,
  finished_at AS finishedAt, summary, error, record_ids_json AS recordIds, usage_json AS usage, cost_usd_estimate AS costUsdEstimate`;

const parseRun = (row: Record<string, unknown>) => ({
  ...row,
  recordIds: JSON.parse(String(row.recordIds)),
  usage: JSON.parse(String(row.usage)),
});

const code = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'a short snake_case code');
const SSE_MAX_CLIENTS = 10;
const SSE_HEARTBEAT_MS = 15_000;

export function agentRouter(ctx: AppContext): Router {
  const { db } = ctx;
  const router = Router();
  let sseClients = 0;

  router.get('/agent/status', (_req, res) => {
    const runtime = ctx.agent();
    if (runtime) return void res.json({ configured: true, ...runtime.status() });
    const control = readControl(db);
    res.json({ configured: false, enabled: false, state: 'not_configured', control, queue: queueCounts(db) });
  });

  // ---- execution control -------------------------------------------------
  router.post('/agent/control/pause', (req, res) => {
    const { reason } = parseInput(z.object({ reason: code.optional() }).strict(), req.body ?? {});
    const runtime = ctx.agent();
    if (runtime) runtime.pause(reason);
    else writeControl(db, 'paused', reason ?? 'paused_by_user', 'user');
    res.json({ ok: true, control: readControl(db), activeRunId: runtime?.status().activeRunId ?? null });
  });

  router.post('/agent/control/resume', (req, res) => {
    const { acknowledgeEmergencyStop } = parseInput(z.object({ acknowledgeEmergencyStop: z.boolean().optional() }).strict(), req.body ?? {});
    const runtime = ctx.agent();
    if (readControl(db).mode === 'stopped' && acknowledgeEmergencyStop !== true) {
      throw new PublicError(409, 'emergency_stop_not_acknowledged', 'The agent was stopped; resume with {"acknowledgeEmergencyStop": true}');
    }
    if (runtime) runtime.resume({ acknowledgeEmergencyStop });
    else writeControl(db, 'active', null, 'user');
    if (runtime && queueCounts(db).pending > 0) ctx.trigger.notify('resume');
    res.json({ ok: true, control: readControl(db) });
  });

  router.post('/agent/control/cancel', (req, res) => {
    const { runId } = parseInput(z.object({ runId: z.string().min(1).max(100).optional() }).strict(), req.body ?? {});
    const runtime = ctx.agent();
    if (!runtime) throw new PublicError(409, 'agent_not_configured', 'The agent is not configured');
    const active = runtime.status().activeRunId;
    if (runId && runId !== active) throw new PublicError(409, 'run_not_active', 'That run is not active');
    const signalled = runtime.cancel(runId);
    res.json({ ok: true, cancelledRunId: signalled ? active : null, control: readControl(db) });
  });

  router.post('/agent/control/emergency-stop', (req, res) => {
    const { reason } = parseInput(z.object({ reason: code.optional() }).strict(), req.body ?? {});
    const runtime = ctx.agent();
    const active = runtime?.status().activeRunId ?? null;
    const signalled = runtime ? runtime.emergencyStop(reason) : (writeControl(db, 'stopped', reason ?? 'emergency_stop', 'user'), false);
    res.json({ ok: true, abortedRunId: signalled ? active : null, control: readControl(db) });
  });

  // ---- history and audit ---------------------------------------------------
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
      // What the run changed, from the append-only lifecycle tables.
      changes: {
        transitions: db
          .prepare(`SELECT id, intention_id AS intentionId, from_status AS fromStatus, to_status AS toStatus, actor, evidence_link_id AS evidenceLinkId, created_at AS createdAt FROM intention_transitions WHERE agent_run_id = ? ORDER BY rowid`)
          .all(req.params.id),
        evidence: db
          .prepare(`SELECT id, intention_id AS intentionId, record_id AS recordId, relation, created_at AS createdAt FROM evidence_links WHERE agent_run_id = ? ORDER BY rowid`)
          .all(req.params.id),
        proposals: db.prepare(`SELECT id, intention_id AS intentionId, to_status AS toStatus, status FROM change_proposals WHERE agent_run_id = ? ORDER BY rowid`).all(req.params.id),
      },
      events: auditEvents(db, { runId: req.params.id, limit: 2000 }),
    });
  });

  router.get('/agent/events', (req, res) => {
    const q = parseInput(
      z.object({ limit: z.coerce.number().int().min(1).max(500).default(100), since: z.coerce.number().int().min(0).optional(), runId: z.string().max(100).optional() }).strict(),
      req.query,
    );
    if (q.since !== undefined || q.runId) return void res.json({ events: auditEvents(db, { since: q.since, runId: q.runId, limit: q.limit }) });
    res.json({ events: ctx.agent()?.events.recent(q.limit) ?? [] });
  });

  // ---- live stream (Server-Sent Events) ------------------------------------
  // Replays persisted events after Last-Event-ID (or ?since=), then streams live ones.
  // Each event's id is its audit sequence number, so ordering is total and a
  // reconnecting client continues exactly where it stopped.
  router.get('/agent/stream', (req, res) => {
    const { since } = parseInput(z.object({ since: z.coerce.number().int().min(0).optional() }).strict(), req.query);
    const runtime = ctx.agent();
    if (!runtime) throw new PublicError(409, 'agent_not_configured', 'The agent is not configured');
    if (sseClients >= SSE_MAX_CLIENTS) throw new PublicError(503, 'too_many_streams', 'Too many open event streams');
    const header = Number.parseInt(String(req.get('last-event-id') ?? ''), 10);
    let last = Number.isFinite(header) && header >= 0 ? header : (since ?? null);

    sseClients++;
    res.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const send = (e: AgentEvent) => {
      if (e.seq !== undefined && last !== null && e.seq <= last) return; // never send an event twice or out of order
      if (e.seq !== undefined) last = e.seq;
      res.write(`${e.seq !== undefined ? `id: ${e.seq}\n` : ''}event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    };
    res.write('retry: 2000\n\n');
    // Replay and subscribe happen synchronously, so no event can fall between them.
    if (last !== null) for (const e of auditEvents(db, { since: last, limit: 1000 })) send(e);
    const unsubscribe = runtime.events.subscribe(send);
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), SSE_HEARTBEAT_MS);
    heartbeat.unref();
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      sseClients--;
    };
    req.on('close', cleanup);
    res.on('error', cleanup);
  });

  return router;
}
