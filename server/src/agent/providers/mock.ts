import type { ModelProvider, ModelRequest, ModelResponse, ToolCall } from '../provider.ts';

/*
 * MOCK providers. They perform NO reasoning: every tool call they make is
 * written in advance by a script. They exist to test the runtime (gateway,
 * budgets, cancellation, acknowledgement, verification) deterministically and
 * must never be presented as AI results.
 */

export const MOCK_MODEL = 'mock-scripted';

export type MockScript = (req: ModelRequest, turn: number) => ModelResponse | Promise<ModelResponse>;

/** A provider whose responses come from a script function. */
export function createScriptedProvider(script: MockScript): ModelProvider & { calls: number } {
  const provider = {
    mode: 'mock' as const,
    model: MOCK_MODEL,
    calls: 0,
    async complete(req: ModelRequest): Promise<ModelResponse> {
      if (req.signal.aborted) throw new DOMException('aborted', 'AbortError');
      provider.calls++;
      return script(req, provider.calls);
    },
  };
  return provider;
}

let callCounter = 0;
export const mockToolCall = (name: string, args: unknown): ToolCall => ({ id: `mock_call_${++callCounter}`, name, arguments: JSON.stringify(args) });

export function mockResponse(opts: { toolCalls?: ToolCall[]; content?: string | null; finishReason?: ModelResponse['finishReason'] }): ModelResponse {
  const toolCalls = opts.toolCalls ?? [];
  return {
    content: opts.content ?? null,
    toolCalls,
    finishReason: opts.finishReason ?? (toolCalls.length ? 'tool_calls' : 'stop'),
    usage: { inputTokens: 0, outputTokens: 0 },
  };
}

/**
 * The provider used when AGENT_PROVIDER=mock. It only inspects (lists records,
 * reads the focus record, searches intentions, verifies) and then reports that
 * no reasoning was performed. It never creates or changes intentions or tasks.
 */
export function createInspectOnlyMockProvider(): ModelProvider {
  return createScriptedProvider((req) => {
    const toolTurns = req.messages.filter((m) => m.role === 'tool').length;
    const focus = /"focus_record_id":"([^"]+)"/.exec(req.messages.find((m) => m.role === 'user')?.content ?? '')?.[1] ?? '';
    const steps = [
      mockToolCall('list_new_records', {}),
      mockToolCall('read_record', { recordId: focus }),
      mockToolCall('search_intentions', { query: 'recent', limit: 5 }),
      mockToolCall('verify_result', {}),
    ];
    const next = steps[toolTurns];
    return next
      ? mockResponse({ toolCalls: [next] })
      : mockResponse({ content: '[MOCK PROVIDER] Inspected the record with scripted tool calls. No AI reasoning was performed and no intentions were changed.' });
  });
}
