import type { Db } from '../db/connection.ts';
import { newId } from '../db/ids.ts';
import { PublicError } from '../lib/errors.ts';
import { logError } from '../lib/log.ts';
import { evaluateToolCall } from '../safety/policy.ts';
import type { RunBudget } from './budget.ts';
import type { AgentEvents } from './events.ts';
import type { ToolCall } from './provider.ts';
import { AGENT_TOOLS, type AgentTool, type ToolContext } from './tools.ts';

/*
 * The single path from a model tool call to execution. In order it checks:
 * budget → allowlist → JSON → schema → safety policy → (writes only)
 * cancellation and claim ownership → execute → audit (tool_events) → event.
 * The model only ever sees a structured JSON result.
 */

export type StopReason = 'budget_exhausted' | 'cancelled' | 'claim_lost';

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
}

export function createToolGateway(tools: readonly AgentTool[] = AGENT_TOOLS) {
  const byName = new Map(tools.map((t) => [t.name, t]));

  function audit(ctx: GatewayRunContext, o: GatewayOutcome, input: unknown, output: unknown, decision: string, startedAt: number) {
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
    ctx.events.emit({ type: 'tool_call', runId: ctx.runId, recordId: ctx.focusRecordId, tool: o.tool.slice(0, 64), status: o.status, code: o.code, durationMs });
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
      if (ctx.signal.aborted) return deny('cancelled', 'the run was cancelled', tool.kind, 'cancelled');
      if (!ctx.holdsClaim()) return deny('claim_not_held', 'this run no longer holds the record', tool.kind, 'claim_lost');
    }

    try {
      const result = tool.run(ctx, parsed.data as never);
      const o = reply({ ok: true, status: 'succeeded', code: null, tool: name, kind: tool.kind }, { ok: true, result });
      audit(ctx, o, parsed.data, tool.summarize ? tool.summarize(result) : result, 'allowed', startedAt);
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
