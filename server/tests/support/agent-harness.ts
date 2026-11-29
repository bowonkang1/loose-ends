import { createAgentEvents } from '../../src/agent/events.ts';
import { createAgentPort } from '../../src/agent/port.ts';
import type { ModelRequest, ModelUsage, ToolCall } from '../../src/agent/provider.ts';
import { createScriptedProvider, type MockScript, mockResponse, mockToolCall } from '../../src/agent/providers/mock.ts';
import { type AgentRuntimeConfig, createAgentRuntime } from '../../src/agent/runtime.ts';
import type { Db } from '../../src/db/connection.ts';
import { createAgentTrigger } from '../../src/services/agent-trigger.ts';

/*
 * Test harness for the agent runtime. Scripts stand in for the model: they
 * choose tool calls from what they see in the conversation. This validates
 * the runtime (gateway, guards, acknowledgement, verification), NOT the
 * quality of real model reasoning.
 */

export const call = mockToolCall;

export interface ScriptView {
  focusId: string;
  /** The focus record envelope exactly as the model receives it. */
  focus: { untrusted_content: string; reliability: string; trusted_provenance: Record<string, unknown> } & Record<string, unknown>;
  /** Parsed tool results of this conversation, in order. */
  results: { ok: boolean; result?: any; error?: { code: string; message: string } }[];
  /** 1-based turn within this record's conversation. */
  turn: number;
  req: ModelRequest;
}

/** Build a script from a per-turn handler returning tool calls (another turn) or final text. */
export function conversation(
  handler: (v: ScriptView) => ToolCall[] | string | Promise<ToolCall[] | string>,
  usage: ModelUsage = { inputTokens: 0, outputTokens: 0 },
): MockScript {
  return async (req) => {
    const user = req.messages.find((m) => m.role === 'user')!.content as string;
    const payload = JSON.parse(user.slice(user.indexOf('\n') + 1));
    const results = req.messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));
    const turn = req.messages.filter((m) => m.role === 'assistant').length + 1;
    const out = await handler({ focusId: payload.focus_record_id, focus: payload.record, results, turn, req });
    const response = Array.isArray(out) ? mockResponse({ toolCalls: out }) : mockResponse({ content: out });
    return { ...response, usage };
  };
}

export const TEST_CONFIG: AgentRuntimeConfig = {
  // Runtime-contract tests opt in to the coverage review explicitly (see agent-coverage.test.ts).
  coverageReview: false,
  batchSize: 5,
  maxTurnsPerRecord: 8,
  staleAfterDays: 30,
  retryBaseMs: 1,
  budget: {
    maxModelRequests: 50,
    maxToolCalls: 100,
    maxTokens: 1_000_000,
    maxOutputTokens: 1_000,
    maxCostUsd: 1,
    maxRuntimeMs: 10_000,
    priceInputPerMTok: 0.75,
    priceOutputPerMTok: 4.5,
  },
};

export function makeAgent(db: Db, script: MockScript, overrides: Partial<Omit<AgentRuntimeConfig, 'budget'>> & { budget?: Partial<AgentRuntimeConfig['budget']> } = {}) {
  const trigger = createAgentTrigger({ debounceMs: 5 });
  const port = createAgentPort(db, trigger);
  const provider = createScriptedProvider(script);
  const events = createAgentEvents({ db });
  const runtime = createAgentRuntime({
    db,
    port,
    provider,
    events,
    config: { ...TEST_CONFIG, ...overrides, budget: { ...TEST_CONFIG.budget, ...overrides.budget } },
  });
  return { trigger, port, provider, events, runtime };
}

export const toolEvents = (db: Db, runId: string) =>
  db.prepare('SELECT tool_name AS tool, status, safety_decision AS decision FROM tool_events WHERE agent_run_id = ? ORDER BY rowid').all(runId) as {
    tool: string;
    status: string;
    decision: string;
  }[];

export const queueRow = (db: Db, recordId: string) =>
  db.prepare('SELECT status, attempts, last_error AS lastError FROM record_queue WHERE record_id = ?').get(recordId) as {
    status: string;
    attempts: number;
    lastError: string | null;
  };

export const intentions = (db: Db) =>
  db.prepare('SELECT id, title, status FROM intentions ORDER BY rowid').all() as { id: string; title: string; status: string }[];

export const openTasks = (db: Db, intentionId: string) =>
  db.prepare("SELECT id, status FROM tasks WHERE intention_id = ? AND status IN ('proposed','pending','in_progress')").all(intentionId);
