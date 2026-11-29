import OpenAI from 'openai';
import type { ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions';
import { AbortedError, type ChatMessage, type ModelProvider, type ModelRequest, type ModelResponse, ProviderError } from '../provider.ts';

export interface OpenAIProviderOptions {
  apiKey: string;
  model: string;
  requestTimeoutMs: number;
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high';
  /** Test seam: replaces the HTTP transport. */
  fetch?: typeof fetch;
}

function toOpenAI(m: ChatMessage): ChatCompletionMessageParam {
  if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
  if (m.role === 'assistant') {
    return {
      role: 'assistant',
      content: m.content,
      ...(m.toolCalls?.length
        ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.arguments } })) }
        : {}),
    };
  }
  return { role: m.role, content: m.content };
}

/** Map SDK errors to content-free codes. Never forwards error messages, which could echo request data. */
function classify(err: unknown): Error {
  if (err instanceof OpenAI.APIUserAbortError) return new AbortedError();
  if (err instanceof OpenAI.APIConnectionTimeoutError) return new ProviderError('timeout', true);
  if (err instanceof OpenAI.APIConnectionError) return new ProviderError('connection_error', true);
  if (err instanceof OpenAI.RateLimitError) return new ProviderError('rate_limited', true);
  if (err instanceof OpenAI.InternalServerError) return new ProviderError('server_error', true);
  if (err instanceof OpenAI.AuthenticationError) return new ProviderError('authentication_failed', false);
  if (err instanceof OpenAI.PermissionDeniedError) return new ProviderError('permission_denied', false);
  if (err instanceof OpenAI.NotFoundError) return new ProviderError('model_not_found', false);
  if (err instanceof OpenAI.BadRequestError) return new ProviderError('bad_request', false);
  if (err instanceof OpenAI.APIError) return new ProviderError(`http_${err.status ?? 'unknown'}`, (err.status ?? 0) >= 500);
  return new ProviderError('unexpected_error', false);
}

/**
 * OpenAI Chat Completions with function calling. Retries are done by the
 * runtime (bounded), so the SDK's own retries are disabled. `store: false`
 * asks OpenAI not to retain the completion for later retrieval.
 */
export function createOpenAIProvider(opts: OpenAIProviderOptions): ModelProvider {
  const client = new OpenAI({ apiKey: opts.apiKey, maxRetries: 0, timeout: opts.requestTimeoutMs, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  return {
    mode: 'openai',
    model: opts.model,
    async complete(req: ModelRequest): Promise<ModelResponse> {
      const tools: ChatCompletionTool[] = req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
      let res;
      try {
        res = await client.chat.completions.create(
          {
            model: opts.model,
            messages: req.messages.map(toOpenAI),
            tools,
            tool_choice: 'auto',
            parallel_tool_calls: false,
            max_completion_tokens: req.maxOutputTokens,
            store: false,
            ...(opts.reasoningEffort ? { reasoning_effort: opts.reasoningEffort } : {}),
          },
          { signal: req.signal },
        );
      } catch (err) {
        throw classify(err);
      }
      const choice = res.choices[0];
      if (!choice) throw new ProviderError('empty_response', true);
      const toolCalls = (choice.message.tool_calls ?? []).flatMap((c) =>
        c.type === 'function' ? [{ id: c.id, name: c.function.name, arguments: c.function.arguments }] : [],
      );
      const reason = choice.finish_reason;
      return {
        content: choice.message.content ?? null,
        toolCalls,
        finishReason: reason === 'stop' || reason === 'tool_calls' || reason === 'length' || reason === 'content_filter' ? reason : 'other',
        usage: { inputTokens: res.usage?.prompt_tokens ?? 0, outputTokens: res.usage?.completion_tokens ?? 0 },
      };
    },
  };
}
