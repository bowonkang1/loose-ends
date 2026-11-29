import { describe, expect, it } from 'vitest';
import { ProviderError } from '../src/agent/provider.ts';
import { createOpenAIProvider } from '../src/agent/providers/openai.ts';
import { toolSpecs } from '../src/agent/tools.ts';

// The real OpenAI provider, exercised through a fake transport: no network, no key.
const KEY = 'sk-test-not-a-real-key-000000000000';

function fakeFetch(status: number, body: unknown, seen: { url?: string; body?: any; headers?: Headers } = {}) {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    seen.url = String(url);
    seen.body = JSON.parse(String(init?.body));
    seen.headers = new Headers(init?.headers);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

const completion = {
  id: 'chatcmpl-1',
  object: 'chat.completion',
  created: 0,
  model: 'gpt-5.4-mini',
  choices: [
    {
      index: 0,
      finish_reason: 'tool_calls',
      message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'search_intentions', arguments: '{"query":"lens"}' } }] },
    },
  ],
  usage: { prompt_tokens: 1234, completion_tokens: 56, total_tokens: 1290 },
};

const request = (signal = new AbortController().signal) => ({
  messages: [
    { role: 'system' as const, content: 'rules' },
    { role: 'user' as const, content: 'record' },
    { role: 'assistant' as const, content: null, toolCalls: [{ id: 'call_0', name: 'list_new_records', arguments: '{}' }] },
    { role: 'tool' as const, toolCallId: 'call_0', content: '{"ok":true}' },
  ],
  tools: toolSpecs(),
  maxOutputTokens: 900,
  signal,
});

describe('OpenAI provider', () => {
  it('sends a bounded, non-stored function-calling request and maps the response', async () => {
    const seen: { url?: string; body?: any; headers?: Headers } = {};
    const provider = createOpenAIProvider({ apiKey: KEY, model: 'gpt-5.4-mini', requestTimeoutMs: 5_000, reasoningEffort: 'low', fetch: fakeFetch(200, completion, seen) });
    const res = await provider.complete(request());

    expect(seen.url).toMatch(/\/chat\/completions$/);
    expect(seen.body).toMatchObject({
      model: 'gpt-5.4-mini', tool_choice: 'auto', parallel_tool_calls: false, max_completion_tokens: 900, store: false, reasoning_effort: 'low',
    });
    expect(seen.body.tools).toHaveLength(11);
    expect(seen.body.tools[0]).toMatchObject({ type: 'function', function: { name: 'list_new_records' } });
    expect(seen.body.messages[2]).toEqual({ role: 'assistant', content: null, tool_calls: [{ id: 'call_0', type: 'function', function: { name: 'list_new_records', arguments: '{}' } }] });
    expect(seen.body.messages[3]).toEqual({ role: 'tool', tool_call_id: 'call_0', content: '{"ok":true}' });
    expect(seen.headers?.get('authorization')).toBe(`Bearer ${KEY}`);

    expect(res).toEqual({
      content: null,
      toolCalls: [{ id: 'call_1', name: 'search_intentions', arguments: '{"query":"lens"}' }],
      finishReason: 'tool_calls',
      usage: { inputTokens: 1234, outputTokens: 56 },
    });
    expect(provider.mode).toBe('openai');
  });

  it.each([
    [429, 'rate_limited', true],
    [500, 'server_error', true],
    [401, 'authentication_failed', false],
    [404, 'model_not_found', false],
    [400, 'bad_request', false],
  ])('maps HTTP %i to a content-free %s error', async (status, code, retryable) => {
    const provider = createOpenAIProvider({ apiKey: KEY, model: 'm', requestTimeoutMs: 5_000, fetch: fakeFetch(status, { error: { message: `problem with key ${KEY}` } }) });
    const err = (await provider.complete(request()).catch((e: unknown) => e)) as ProviderError;
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ code, retryable });
    expect(err.message).not.toContain(KEY);
  });
});

describe('provider selection', () => {
  it('requires a key for the real provider and labels the mock', async () => {
    const { parseEnv } = await import('../src/config/env.ts');
    const { providerFromEnv } = await import('../src/agent/setup.ts');
    expect(() => providerFromEnv(parseEnv({ AGENT_PROVIDER: 'openai' }))).toThrow(/requires OPENAI_API_KEY/);
    expect(providerFromEnv(parseEnv({ AGENT_PROVIDER: 'openai', OPENAI_API_KEY: KEY }))).toMatchObject({ mode: 'openai', model: 'gpt-5.4-mini' });
    expect(providerFromEnv(parseEnv({ AGENT_PROVIDER: 'mock' }))).toMatchObject({ mode: 'mock', model: 'mock-scripted' });
    expect(parseEnv({}).AGENT_ENABLED).toBe(false);
  });
});

describe('reasoning-effort compatibility', () => {
  it('warns (without secrets) about settings the model rejects with function tools', async () => {
    const { parseEnv } = await import('../src/config/env.ts');
    const { reasoningEffortWarning } = await import('../src/agent/setup.ts');
    expect(parseEnv({}).AGENT_REASONING_EFFORT).toBe('none');
    expect(reasoningEffortWarning(parseEnv({ AGENT_PROVIDER: 'openai' }))).toBeNull();
    expect(reasoningEffortWarning(parseEnv({ AGENT_PROVIDER: 'openai', AGENT_REASONING_EFFORT: 'default' }))).toBeNull();
    const warning = reasoningEffortWarning(parseEnv({ AGENT_PROVIDER: 'openai', AGENT_REASONING_EFFORT: 'low', OPENAI_API_KEY: KEY }));
    expect(warning).toMatch(/set AGENT_REASONING_EFFORT=none/);
    expect(warning).not.toContain(KEY);
    expect(reasoningEffortWarning(parseEnv({ AGENT_PROVIDER: 'mock', AGENT_REASONING_EFFORT: 'low' }))).toBeNull();
  });
});
