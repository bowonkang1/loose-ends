import type { ModelUsage } from './provider.ts';

export interface BudgetLimits {
  maxModelRequests: number;
  maxToolCalls: number;
  maxTokens: number;
  maxOutputTokens: number;
  maxCostUsd: number;
  maxRuntimeMs: number;
  priceInputPerMTok: number;
  priceOutputPerMTok: number;
}

export interface BudgetUsage {
  modelRequests: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export type BudgetCheck = { ok: true } | { ok: false; reason: 'model_requests' | 'tool_calls' | 'tokens' | 'cost' | 'runtime' };

/** Rough request size: ~4 characters per token. Only used for the pre-call check. */
export const estimateTokens = (value: unknown): number => Math.ceil(JSON.stringify(value).length / 4);

/**
 * Per-run budget. Before each model request it checks the worst case (the
 * estimated input plus the maximum allowed output) against what remains; after
 * each response it records the provider's actual usage.
 */
export class RunBudget {
  readonly limits: BudgetLimits;
  readonly used: BudgetUsage = { modelRequests: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
  private readonly startedAt: number;
  private readonly now: () => number;

  constructor(limits: BudgetLimits, now: () => number = Date.now) {
    this.limits = limits;
    this.now = now;
    this.startedAt = now();
  }

  cost(usage: ModelUsage): number {
    return (usage.inputTokens * this.limits.priceInputPerMTok + usage.outputTokens * this.limits.priceOutputPerMTok) / 1_000_000;
  }

  remainingMs(): number {
    return this.limits.maxRuntimeMs - (this.now() - this.startedAt);
  }

  checkModelRequest(estimatedInputTokens: number): BudgetCheck {
    if (this.remainingMs() <= 0) return { ok: false, reason: 'runtime' };
    if (this.used.modelRequests >= this.limits.maxModelRequests) return { ok: false, reason: 'model_requests' };
    const worst = { inputTokens: estimatedInputTokens, outputTokens: this.limits.maxOutputTokens };
    if (this.used.inputTokens + this.used.outputTokens + worst.inputTokens + worst.outputTokens > this.limits.maxTokens) {
      return { ok: false, reason: 'tokens' };
    }
    if (this.used.costUsd + this.cost(worst) > this.limits.maxCostUsd) return { ok: false, reason: 'cost' };
    return { ok: true };
  }

  recordModelUsage(usage: ModelUsage): void {
    this.used.modelRequests++;
    this.used.inputTokens += usage.inputTokens;
    this.used.outputTokens += usage.outputTokens;
    this.used.costUsd += this.cost(usage);
  }

  checkToolCall(): BudgetCheck {
    if (this.remainingMs() <= 0) return { ok: false, reason: 'runtime' };
    return this.used.toolCalls >= this.limits.maxToolCalls ? { ok: false, reason: 'tool_calls' } : { ok: true };
  }

  recordToolCall(): void {
    this.used.toolCalls++;
  }
}
