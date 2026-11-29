import type { Env } from '../config/env.ts';
import type { Db } from '../db/connection.ts';
import type { AgentEvents } from './events.ts';
import type { AgentPort } from './port.ts';
import type { OwnerIdentity } from './prompt.ts';
import type { ModelProvider } from './provider.ts';
import { createInspectOnlyMockProvider } from './providers/mock.ts';
import { createOpenAIProvider } from './providers/openai.ts';
import { type AgentRuntime, type AgentRuntimeConfig, createAgentRuntime } from './runtime.ts';

export function runtimeConfigFromEnv(env: Env, fallbackOwner: OwnerIdentity | null = null): AgentRuntimeConfig {
  return {
    owner: env.AGENT_OWNER_NAME ? { name: env.AGENT_OWNER_NAME, email: env.AGENT_OWNER_EMAIL } : fallbackOwner,
    batchSize: env.AGENT_BATCH_SIZE,
    maxTurnsPerRecord: env.AGENT_MAX_TURNS_PER_RECORD,
    staleAfterDays: env.AGENT_STALE_AFTER_DAYS,
    reviewTime: env.AGENT_REVIEW_TIME,
    totalBudgetUsd: env.AGENT_TOTAL_BUDGET_USD,
    priorSpendUsd: env.AGENT_BUDGET_PRIOR_SPEND_USD,
    coverageReview: env.AGENT_COVERAGE_REVIEW,
    costSafetyMargin: env.AGENT_COST_SAFETY_MARGIN,
    contextCandidates: env.AGENT_CONTEXT_CANDIDATES,
    maxRunsPerDrain: env.AGENT_MAX_RUNS_PER_DRAIN,
    budget: {
      maxModelRequests: env.AGENT_MAX_MODEL_REQUESTS,
      maxToolCalls: env.AGENT_MAX_TOOL_CALLS,
      maxTokens: env.AGENT_MAX_TOKENS,
      maxOutputTokens: env.AGENT_MAX_OUTPUT_TOKENS,
      maxCostUsd: env.AGENT_MAX_COST_USD,
      maxRuntimeMs: env.AGENT_MAX_RUNTIME_MS,
      priceInputPerMTok: env.AGENT_PRICE_INPUT_PER_MTOK,
      priceOutputPerMTok: env.AGENT_PRICE_OUTPUT_PER_MTOK,
    },
  };
}

/** The configured provider. The real provider needs a key; the mock must be chosen explicitly. */
/**
 * Known provider incompatibility (verified in Phase 4.5): on Chat Completions,
 * gpt-5.x models reject function tools combined with reasoning_effort other
 * than 'none' (HTTP 400). Returns a content-free warning, or null.
 */
export function reasoningEffortWarning(env: Env): string | null {
  if (env.AGENT_PROVIDER !== 'openai' || env.AGENT_REASONING_EFFORT === 'none' || env.AGENT_REASONING_EFFORT === 'default') return null;
  return `AGENT_REASONING_EFFORT=${env.AGENT_REASONING_EFFORT} may be rejected with function tools on Chat Completions (gpt-5.4-mini requires 'none'); set AGENT_REASONING_EFFORT=none`;
}

export function providerFromEnv(env: Env): ModelProvider {
  if (env.AGENT_PROVIDER === 'mock') return createInspectOnlyMockProvider();
  if (!env.OPENAI_API_KEY) throw new Error('AGENT_PROVIDER=openai requires OPENAI_API_KEY');
  const warning = reasoningEffortWarning(env);
  if (warning) console.warn(`[agent] warning: ${warning}`);
  return createOpenAIProvider({
    apiKey: env.OPENAI_API_KEY,
    model: env.OPENAI_MODEL,
    requestTimeoutMs: env.AGENT_REQUEST_TIMEOUT_MS,
    reasoningEffort: env.AGENT_REASONING_EFFORT === 'default' ? undefined : env.AGENT_REASONING_EFFORT,
  });
}

export function buildAgentRuntime(env: Env, db: Db, port: AgentPort, events: AgentEvents, fallbackOwner: OwnerIdentity | null = null): AgentRuntime {
  return createAgentRuntime({ db, port, provider: providerFromEnv(env), config: runtimeConfigFromEnv(env, fallbackOwner), events });
}
