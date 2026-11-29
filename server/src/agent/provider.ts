/*
 * Model-provider abstraction. The runtime speaks this provider-neutral shape;
 * `providers/openai.ts` maps it to the OpenAI Chat Completions API and
 * `providers/mock.ts` returns scripted responses for tests (no reasoning).
 */

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string };

export interface ToolCall {
  id: string;
  name: string;
  /** Raw JSON text exactly as the model produced it; validated by the gateway. */
  arguments: string;
}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the arguments. */
  parameters: Record<string, unknown>;
}

export interface ModelRequest {
  messages: readonly ChatMessage[];
  tools: readonly ToolSpec[];
  maxOutputTokens: number;
  signal: AbortSignal;
}

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ModelResponse {
  content: string | null;
  toolCalls: ToolCall[];
  finishReason: 'stop' | 'tool_calls' | 'length' | 'content_filter' | 'other';
  usage: ModelUsage;
}

export type ProviderMode = 'openai' | 'mock';

export interface ModelProvider {
  readonly mode: ProviderMode;
  readonly model: string;
  complete(request: ModelRequest): Promise<ModelResponse>;
}

/** Content-free provider failure. `retryable` marks transient errors (rate limit, 5xx, network, timeout). */
export class ProviderError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, retryable: boolean) {
    super(`model provider error: ${code}`);
    this.name = 'ProviderError';
    this.code = code;
    this.retryable = retryable;
  }
}

/** Thrown when the run's AbortSignal fires (cancellation or runtime limit). */
export class AbortedError extends Error {
  constructor() {
    super('aborted');
    this.name = 'AbortedError';
  }
}
