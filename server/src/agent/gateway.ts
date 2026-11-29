import type { Db } from '../db/connection.ts';
import { newId } from '../db/ids.ts';
import { PublicError } from '../lib/errors.ts';
import { logError } from '../lib/log.ts';
import { evaluateToolCall } from '../safety/policy.ts';
import type { RunBudget } from './budget.ts';
import type { AgentEvents } from './events.ts';
import type { ToolCall } from './provider.ts';
import { AGENT_TOOLS, type AgentTool, type ToolContext } from './tools.ts';
import type { Mutation } from './verify.ts';

/*
 * The single path from a model tool call to execution. In order it checks:
 * execution permission (cancellation / emergency stop) → budget → allowlist →
 * JSON → schema → safety policy → (writes only) execution permission again,
 * cancellation and claim ownership, immediately before the write → execute →
 * audit (tool_events) → events. Tools run synchronously, so nothing can
 * interleave between the final permission check and the write's transaction.
 * The model only ever sees a structured JSON result.
 */

export type StopReason = 'budget_exhausted' | 'cancelled' | 'claim_lost' | 'emergency_stop';

export interface GatewayOutcome {
  ok: boolean;
  /** JSON string returned to the model as the tool result. */
  content: string;
  status: 'succeeded' | 'failed' | 'denied';
  code: string | null;
  tool: string;
  kind: 'read' | 'write' | null;
  /** Set when the run must stop: no further tool calls are authorized. */
  stop?: StopReason;
}

export interface GatewayRunContext extends ToolContext {
  budget: RunBudget;
  signal: AbortSignal;
  holdsClaim(): boolean;
  events: AgentEvents;
  /** Persistent execution permission (emergency stop); checked before every call and again before writes. */
  executionAllowed?(): boolean;
}

const SAFE_INPUT_KEYS = ['intentionId', 'expectedStatus', 'toStatus', 'category', 'ownerRole', 'timing', 'kind', 'outcome', 'taskId', 'recordId'] as const;
const SAFE_RESULT_KEYS = ['intentionId', 'transitionId', 'proposalId', 'taskId', 'status', 'deduplicated', 'recorded'] as const;

/** Content-free summary of a write decision: ids, statuses, categories and relations, never excerpts or text. */
export function decisionSummary(input: unknown, result: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const i = (input ?? {}) as Record<string, unknown>;
  const r = (result ?? {}) as Record<string, unknown>;
  for (const k of SAFE_INPUT_KEYS) if (typeof i[k] === 'string' || typeof i[k] === 'boolean') out[k] = i[k];
  const t = i.transition as Record<string, unknown> | undefined;
  if (t && typeof t.toStatus === 'string') out.toStatus = t.toStatus;
  if (t && t.nextAction) out.nextAction = 'proposed';
  if (Array.isArray(i.evidence)) out.relations = (i.evidence as { relation?: unknown }[]).map((e) => (typeof e.relation === 'string' ? e.relation : '?'));
  if (Array.isArray(i.conditions)) out.conditions = i.conditions.length;
  for (const k of SAFE_RESULT_KEYS) if (typeof r[k] === 'string' || typeof r[k] === 'boolean') out[`result_${k}`] = r[k];
  if (Array.isArray(r.taskIds)) out.result_taskIds = r.taskIds.filter((x) => typeof x === 'string');
  return out;
}

export function createToolGateway(tools: readonly AgentTool[] = AGENT_TOOLS) {
  const byName = new Map(tools.map((t) => [t.name, t]));

  function emitMutations(ctx: GatewayRunContext, mutations: readonly Mutation[]) {
    const base = { runId: ctx.runId, recordId: ctx.focusRecordId };
    for (const m of mutations) {
      if (m.kind === 'intention_created') {
        const row = ctx.db.prepare('SELECT status FROM intentions WHERE id = ?').get(m.intentionId) as { status: string } | undefined;
        ctx.events.emit({ type: 'intention_created', ...base, intentionId: m.intentionId, status: row?.status ?? 'unknown' });
      } else if (m.kind === 'intention_changed') {
        if (m.evidenceIds.length) ctx.events.emit({ type: 'evidence_linked', ...base, intentionId: m.intentionId, evidenceIds: m.evidenceIds });
        ctx.events.emit({ type: 'intention_updated', ...base, intentionId: m.intentionId, status: m.status, transitionId: m.transitionId });
      } else if (m.kind === 'task_created') {
        ctx.events.emit({ type: 'task_created', ...base, intentionId: m.intentionId, taskId: m.taskId });
      } else if (m.kind === 'proposal_created') {
        const p = ctx.db.prepare('SELECT to_status FROM change_proposals WHERE id = ?').get(m.proposalId) as { to_status: string } | undefined;
        ctx.events.emit({ type: 'proposal_created', ...base, intentionId: m.intentionId, proposalId: m.proposalId, toStatus: p?.to_status ?? 'unknown' });
      }
    }
  }

  function audit(ctx: GatewayRunContext, o: GatewayOutcome, input: unknown, output: unknown, decision: string, startedAt: number, summary?: Record<string, unknown>) {
    const durationMs = Date.now() - startedAt;
    ctx.db
      .prepare(
        `INSERT INTO tool_events (id, agent_run_id, tool_name, status, input_json, output_json, safety_decision, duration_ms, record_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        newId('toolEvent'),
        ctx.runId,
        o.tool.slice(0, 64),
        o.status,
        input === undefined ? null : JSON.stringify(input),
        output === undefined ? null : JSON.stringify(output),
        decision,
        durationMs,
        ctx.focusRecordId,
      );
    ctx.events.emit({
      type: 'tool_call', runId: ctx.runId, recordId: ctx.focusRecordId, tool: o.tool.slice(0, 64), status: o.status, code: o.code, durationMs, kind: o.kind,
      ...(summary ? { decision: summary } : {}),
    });
  }

  function execute(call: ToolCall, ctx: GatewayRunContext): GatewayOutcome {
    const startedAt = Date.now();
    const name = /^[a-z_]{1,64}$/.test(call.name) ? call.name : 'invalid_tool_name';
    const reply = (o: Omit<GatewayOutcome, 'content'>, payload: unknown): GatewayOutcome => ({ ...o, content: JSON.stringify(payload) });
    const deny = (code: string, message: string, kind: GatewayOutcome['kind'], stop?: StopReason) => {
      const o = reply({ ok: false, status: 'denied', code, tool: name, kind, stop }, { ok: false, error: { code, message } });
      audit(ctx, o, undefined, undefined, code, startedAt);
      return o;
    };

    const allowed = () => ctx.executionAllowed?.() ?? true;
    if (ctx.signal.aborted || !allowed()) {
      const stop: StopReason = ctx.signal.reason === 'emergency_stop' || !allowed() ? 'emergency_stop' : 'cancelled';
      return deny(stop, stop === 'emergency_stop' ? 'the agent was stopped' : 'the run was cancelled', null, stop);
    }

    const budget = ctx.budget.checkToolCall();
    if (!budget.ok) return deny('budget_exhausted', `tool call budget exhausted (${budget.reason})`, null, 'budget_exhausted');
    ctx.budget.recordToolCall();

    const tool = byName.get(call.name);
    if (!tool) return deny('unknown_tool', `"${name}" is not an available tool`, null);

    let raw: unknown;
    try {
      raw = call.arguments.trim() === '' ? {} : JSON.parse(call.arguments);
    } catch {
      return deny('invalid_json', 'tool arguments must be a JSON object', tool.kind);
    }
    const parsed = tool.input.safeParse(raw);
    if (!parsed.success) {
      const paths = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || '(root)'))];
      const o = reply(
        { ok: false, status: 'failed', code: 'invalid_arguments', tool: name, kind: tool.kind },
        { ok: false, error: { code: 'invalid_arguments', message: `invalid arguments at: ${paths.join(', ')}`, issues: parsed.error.issues.map((i) => i.message).slice(0, 5) } },
      );
      audit(ctx, o, { invalid: true, paths }, undefined, 'allowed', startedAt);
      return o;
    }

    const policy = evaluateToolCall(tool);
    if (!policy.allowed) return deny('policy_denied', policy.reason, tool.kind);
    if (tool.kind === 'write') {
      if (!allowed()) return deny('emergency_stop', 'the agent was stopped', tool.kind, 'emergency_stop');
      if (ctx.signal.aborted) return deny('cancelled', 'the run was cancelled', tool.kind, ctx.signal.reason === 'emergency_stop' ? 'emergency_stop' : 'cancelled');
      if (!ctx.holdsClaim()) return deny('claim_not_held', 'this run no longer holds the record', tool.kind, 'claim_lost');
    }

    try {
      const before = ctx.state.mutations.length;
      const result = tool.run(ctx, parsed.data as never);
      const o = reply({ ok: true, status: 'succeeded', code: null, tool: name, kind: tool.kind }, { ok: true, result });
      audit(ctx, o, parsed.data, tool.summarize ? tool.summarize(result) : result, 'allowed', startedAt, tool.kind === 'write' ? decisionSummary(parsed.data, result) : undefined);
      emitMutations(ctx, ctx.state.mutations.slice(before));
      return o;
    } catch (err) {
      const known = err instanceof PublicError;
      if (!known) logError('agent-gateway', err);
      const code = known ? err.code : 'internal_error';
      const message = known ? err.message : 'the tool failed unexpectedly';
      const o = reply({ ok: false, status: 'failed', code, tool: name, kind: tool.kind }, { ok: false, error: { code, message } });
      audit(ctx, o, parsed.data, { error: code }, 'allowed', startedAt);
      return o;
    }
  }

  return { execute, tools };
}
