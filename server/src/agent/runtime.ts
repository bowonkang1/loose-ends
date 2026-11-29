import { setTimeout as sleep } from 'node:timers/promises';
import type { Db } from '../db/connection.ts';
import { newId } from '../db/ids.ts';
import { logError } from '../lib/log.ts';
import { parseInstant } from '../lib/time.ts';
import { QUEUE_LIMITS } from '../services/queue.ts';
import type { StoredRecord } from '../services/record-reader.ts';
import { type BudgetLimits, estimateTokens, RunBudget } from './budget.ts';
import { type AgentEvents, createAgentEvents } from './events.ts';
import { createToolGateway, type StopReason } from './gateway.ts';
import type { AgentPort } from './port.ts';
import { COVERAGE_REQUEST, coverageFixRequest, focusMessage, type OwnerIdentity, SYSTEM_PROMPT } from './prompt.ts';
import { AbortedError, type ChatMessage, type ModelProvider, type ModelResponse, ProviderError } from './provider.ts';
import { type ConversationState, recordEnvelope, toolSpecs } from './tools.ts';
import { type Verification, verifyOutcome } from './verify.ts';

/*
 * Bounded agent runtime. One run claims a small batch of queued records and
 * gives each record its own tool-calling conversation. The runtime fixes the
 * procedure (claim → per-record conversation → verify → acknowledge); the model
 * decides which tools to call and with what arguments.
 *
 * Acknowledgement is per record: processed only after the conversation ended
 * normally AND the deterministic postconditions passed; failed (retried later,
 * bounded) if the model misbehaved or verification failed; released (no
 * attempt spent) if the run stopped for reasons outside the record
 * (cancellation, budget, timeout, provider outage, lost claim).
 */

export interface AgentRuntimeConfig {
  batchSize: number;
  maxTurnsPerRecord: number;
  budget: BudgetLimits;
  staleAfterDays: number;
  /** Fixed review time for staleness (ISO-8601); defaults to the clock. */
  reviewTime?: string;
  /**
   * Cumulative estimated-cost cap across ALL runs recorded in this database.
   * Each run is limited to what remains; no run starts if one worst-case request would not fit.
   */
  totalBudgetUsd?: number;
  /** Whose intentions the agent tracks (configuration, not record content). */
  owner?: OwnerIdentity | null;
  /** Ask for a coverage review (submit_coverage) before a record is finished. Default true. */
  coverageReview?: boolean;
  /** Estimated spend recorded elsewhere (e.g. other scratch databases) that counts toward totalBudgetUsd. */
  priorSpendUsd?: number;
  workerId?: string;
  providerRetries?: number;
  retryBaseMs?: number;
  maxConsecutiveToolErrors?: number;
}

export type RunOutcome =
  | 'completed'
  | 'partial'
  | 'no_progress'
  | 'cancelled'
  | 'budget_exhausted'
  | 'timed_out'
  | 'provider_error'
  | 'claim_lost'
  | 'internal_error';

export interface CoverageOutcome {
  status: 'complete' | 'incomplete' | 'missing' | 'disabled';
  items: number;
  issues: number;
  reviewRequests: number;
}

export interface RecordResult {
  recordId: string;
  status: 'processed' | 'failed' | 'released';
  reason: string | null;
  summary: string | null;
  turns: number;
  toolCalls: number;
  verification: Verification | null;
  coverage?: CoverageOutcome;
}

export interface RunResult {
  runId: string;
  status: 'succeeded' | 'failed' | 'aborted';
  outcome: RunOutcome;
  records: RecordResult[];
  usage: RunBudget['used'];
}

export interface AgentRuntimeStatus {
  enabled: boolean;
  providerMode: string;
  model: string;
  activeRunId: string | null;
  limits: BudgetLimits & { batchSize: number; maxTurnsPerRecord: number };
  /** Cumulative cap across all runs (null: none) and the estimated cost recorded so far. */
  totalBudget: { capUsd: number | null; spentUsd: number; priorSpendUsd: number };
}

export interface AgentRuntime {
  /** Claim and process one batch. Resolves null when there was nothing to do or the agent is disabled. */
  runOnce(trigger: string): Promise<RunResult | null>;
  /** Run batches until the queue is empty, a run does not fully succeed, or 10 runs have happened. */
  drain(trigger: string): Promise<RunResult[]>;
  /** Cancel the active run (optionally only if it matches runId). Returns true if a run was signalled. */
  cancel(runId?: string): boolean;
  /** Kill switch: disabling cancels the active run and prevents new ones. */
  setEnabled(enabled: boolean): void;
  status(): AgentRuntimeStatus;
  events: AgentEvents;
}

const MAX_COVERAGE_REQUESTS = 2;

const TRIGGERS: Record<string, string> = { inbox: 'file_watch', api: 'api', demo: 'manual', startup: 'manual', manual: 'manual', schedule: 'schedule' };
const RUN_STATUS: Record<RunOutcome, RunResult['status']> = {
  completed: 'succeeded',
  partial: 'failed',
  no_progress: 'failed',
  provider_error: 'failed',
  claim_lost: 'failed',
  internal_error: 'failed',
  cancelled: 'aborted',
  budget_exhausted: 'aborted',
  timed_out: 'aborted',
};

type Released = { status: 'released'; reason: string; stop: Exclude<RunOutcome, 'completed' | 'partial' | 'no_progress'> };

export function createAgentRuntime(deps: {
  db: Db;
  port: AgentPort;
  provider: ModelProvider;
  config: AgentRuntimeConfig;
  events?: AgentEvents;
  now?: () => number;
}): AgentRuntime {
  const { db, port, provider, config } = deps;
  const events = deps.events ?? createAgentEvents();
  const now = deps.now ?? Date.now;
  const gateway = createToolGateway();
  const specs = toolSpecs(gateway.tools);
  const workerId = config.workerId ?? 'agent';
  const retries = config.providerRetries ?? 2;
  const retryBaseMs = config.retryBaseMs ?? 500;
  const maxToolErrors = config.maxConsecutiveToolErrors ?? 4;
  const leaseMs = Math.min(QUEUE_LIMITS.maxLeaseMs, config.budget.maxRuntimeMs + 60_000);
  let enabled = true;
  let active: { runId: string; controller: AbortController } | null = null;
  let busy: Promise<RunResult | null> | null = null;

  function reviewAtMs(): number {
    return parseInstant(config.reviewTime) ?? now();
  }

  async function callModel(messages: ChatMessage[], signal: AbortSignal, budget: RunBudget): Promise<ModelResponse> {
    for (let attempt = 0; ; attempt++) {
      if (signal.aborted) throw new AbortedError();
      try {
        return await provider.complete({ messages, tools: specs, maxOutputTokens: config.budget.maxOutputTokens, signal });
      } catch (err) {
        if (signal.aborted || err instanceof AbortedError) throw new AbortedError();
        const transient = err instanceof ProviderError ? err.retryable : false;
        if (!transient || attempt >= retries || budget.remainingMs() <= 0) throw err instanceof ProviderError ? err : new ProviderError('unexpected_error', false);
        try {
          await sleep(retryBaseMs * 3 ** attempt, undefined, { signal });
        } catch {
          throw new AbortedError();
        }
      }
    }
  }

  const stopFromSignal = (signal: AbortSignal): Released => {
    const timedOut = signal.reason === 'timeout';
    return { status: 'released', reason: timedOut ? 'timed_out' : 'cancelled', stop: timedOut ? 'timed_out' : 'cancelled' };
  };
  const stopFromGateway = (stop: StopReason): Released => ({ status: 'released', reason: stop, stop });

  async function processRecord(
    runId: string,
    claimId: string,
    record: StoredRecord,
    claimRecordIds: string[],
    budget: RunBudget,
    signal: AbortSignal,
  ): Promise<{ result: RecordResult; stop?: Released['stop'] }> {
    const state: ConversationState = { searched: false, mutations: [], readHashes: new Map([[record.id, record.contentHash]]), lastSearchMatchIds: [] };
    const toolCtx = {
      db,
      runId,
      claimId,
      focusRecordId: record.id,
      claimRecordIds,
      reviewAtMs: reviewAtMs(),
      staleAfterDays: config.staleAfterDays,
      owner: config.owner ?? null,
      state,
      budget,
      signal,
      events,
      holdsClaim: () => port.holds(claimId, record.id),
    };
    const messages: ChatMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: focusMessage({
          focusRecordId: record.id,
          reviewTime: new Date(toolCtx.reviewAtMs).toISOString(),
          claimSize: claimRecordIds.length,
          owner: config.owner ?? null,
          record: recordEnvelope(record, db),
        }),
      },
    ];
    let turns = 0;
    let toolCalls = 0;
    let consecutiveErrors = 0;
    let reviewRequests = 0;
    const coverageOn = config.coverageReview !== false;
    const coverageOutcome = (): CoverageOutcome => ({
      status: !coverageOn ? 'disabled' : !state.coverage ? 'missing' : state.coverage.accepted ? 'complete' : 'incomplete',
      items: state.coverage?.items ?? 0,
      issues: state.coverage?.issues.length ?? 0,
      reviewRequests,
    });
    const done = (status: RecordResult['status'], reason: string | null, summary: string | null = null, verification: Verification | null = null): RecordResult => ({
      recordId: record.id,
      status,
      reason,
      summary,
      turns,
      toolCalls,
      verification,
      coverage: coverageOutcome(),
    });
    const release = (r: Released) => ({ result: done('released', r.reason), stop: r.stop });

    for (;;) {
      if (signal.aborted) return release(stopFromSignal(signal));
      if (turns >= config.maxTurnsPerRecord) return { result: done('failed', 'turn_limit') };
      const check = budget.checkModelRequest(estimateTokens({ messages, specs }));
      if (!check.ok) return release({ status: 'released', reason: 'budget_exhausted', stop: check.reason === 'runtime' ? 'timed_out' : 'budget_exhausted' });

      let response: ModelResponse;
      try {
        response = await callModel(messages, signal, budget);
      } catch (err) {
        if (err instanceof AbortedError) return release(stopFromSignal(signal));
        return release({ status: 'released', reason: err instanceof ProviderError ? err.code : 'provider_error', stop: 'provider_error' });
      }
      turns++;
      budget.recordModelUsage(response.usage);
      events.emit({ type: 'model_request', runId, recordId: record.id, turn: turns, ...response.usage, toolCalls: response.toolCalls.length });

      const calls = response.toolCalls.slice(0, 8); // malformed responses with many calls are capped
      messages.push({ role: 'assistant', content: response.content, toolCalls: calls });
      if (!calls.length) {
        if (response.finishReason === 'length') return { result: done('failed', 'truncated_output') };
        if (response.finishReason === 'content_filter') return { result: done('failed', 'content_filtered') };
        // Bounded coverage review (at most two requests; still subject to turn, budget and cancellation checks).
        if (coverageOn && reviewRequests < MAX_COVERAGE_REQUESTS) {
          const request = !state.coverage ? COVERAGE_REQUEST : !state.coverage.accepted ? coverageFixRequest(state.coverage.issues) : null;
          if (request) {
            reviewRequests++;
            messages.push({ role: 'user', content: request });
            continue;
          }
        }
        const summary = (response.content ?? '').trim().slice(0, 2000) || null;
        const verification = verifyOutcome(db, { runId, mutations: state.mutations, readHashes: state.readHashes });
        return { result: done(verification.ok ? 'processed' : 'failed', verification.ok ? null : 'verification_failed', summary, verification) };
      }

      for (const call of calls) {
        toolCalls++;
        const outcome = gateway.execute(call, toolCtx);
        messages.push({ role: 'tool', toolCallId: call.id, content: outcome.content });
        // No further calls are authorized once the gateway signals a stop; remaining calls are not executed.
        if (outcome.stop) return release(stopFromGateway(outcome.stop));
        consecutiveErrors = outcome.ok ? 0 : consecutiveErrors + 1;
        if (consecutiveErrors >= maxToolErrors) return { result: done('failed', 'malformed_model_output') };
      }
    }
  }

  function startRunRow(runId: string, trigger: string, recordIds: string[]) {
    db.prepare(
      `INSERT INTO agent_runs (id, trigger, status, model, provider_mode, record_ids_json) VALUES (?, ?, 'running', ?, ?, ?)`,
    ).run(runId, TRIGGERS[trigger] ?? 'manual', provider.model, provider.mode, JSON.stringify(recordIds));
  }

  function finishRunRow(runId: string, outcome: RunOutcome, records: RecordResult[], budget: RunBudget) {
    const counts = { processed: 0, failed: 0, released: 0 };
    for (const r of records) counts[r.status]++;
    db.prepare(
      `UPDATE agent_runs SET status = ?, outcome = ?, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), summary = ?, error = ?,
         usage_json = ?, cost_usd_estimate = ?
       WHERE id = ?`,
    ).run(
      RUN_STATUS[outcome],
      outcome,
      `${counts.processed} processed, ${counts.failed} failed, ${counts.released} released`,
      outcome === 'completed' ? null : outcome,
      JSON.stringify(budget.used),
      budget.used.costUsd,
      runId,
    );
  }

  /** Per-run budget, capped by what remains of the cumulative budget; null if not even one request fits. */
  function runBudgetLimits(): BudgetLimits | null {
    if (config.totalBudgetUsd === undefined) return config.budget;
    const { spent } = db.prepare('SELECT COALESCE(SUM(cost_usd_estimate), 0) AS spent FROM agent_runs').get() as { spent: number };
    const remaining = config.totalBudgetUsd - (config.priorSpendUsd ?? 0) - spent;
    const probe = new RunBudget(config.budget, now);
    const oneRequest = probe.cost({ inputTokens: 8_000, outputTokens: config.budget.maxOutputTokens });
    if (remaining < oneRequest) return null;
    return { ...config.budget, maxCostUsd: Math.min(config.budget.maxCostUsd, remaining) };
  }

  async function runOnceInner(trigger: string): Promise<RunResult | null> {
    if (!enabled) return null;
    const limits = runBudgetLimits();
    if (!limits) {
      events.emit({ type: 'budget_exhausted', scope: 'total', totalBudgetUsd: config.totalBudgetUsd ?? 0 });
      return null;
    }
    const claim = port.claim({ workerId, limit: config.batchSize, leaseMs });
    if (!claim.records.length) return null;

    const runId = newId('agentRun');
    const recordIds = claim.records.map((r) => r.id);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort('timeout'), config.budget.maxRuntimeMs);
    active = { runId, controller };
    const budget = new RunBudget(limits, now);
    const results: RecordResult[] = [];
    let stop: Released['stop'] | undefined;

    startRunRow(runId, trigger, recordIds);
    events.emit({ type: 'run_started', runId, trigger, recordIds, providerMode: provider.mode, model: provider.model });
    try {
      for (const record of claim.records) {
        if (stop) {
          results.push({ recordId: record.id, status: 'released', reason: stop, summary: null, turns: 0, toolCalls: 0, verification: null });
          continue;
        }
        if (port.renew(claim.claimId, leaseMs).renewed === 0 || !port.holds(claim.claimId, record.id)) {
          stop = 'claim_lost';
          results.push({ recordId: record.id, status: 'released', reason: 'claim_lost', summary: null, turns: 0, toolCalls: 0, verification: null });
          continue;
        }
        events.emit({ type: 'record_started', runId, recordId: record.id });
        const { result, stop: recordStop } = await processRecord(runId, claim.claimId, record, recordIds, budget, controller.signal);
        stop = recordStop;

        // Acknowledge only what this claim still holds; a lost claim authorizes nothing.
        if (result.status === 'processed' && port.holds(claim.claimId, record.id)) {
          port.complete(claim.claimId, { recordIds: [record.id], agentRunId: runId });
        } else if (result.status === 'processed') {
          result.status = 'released';
          result.reason = 'claim_lost';
          stop = 'claim_lost';
        } else if (result.status === 'failed' && port.holds(claim.claimId, record.id)) {
          port.fail(claim.claimId, record.id, result.reason ?? 'agent_failed');
        } else if (result.status === 'failed') {
          result.status = 'released'; // the claim was lost; the final release returns it without spending an attempt
          result.reason = 'claim_lost';
          stop = 'claim_lost';
        }
        results.push(result);
        events.emit({ type: 'record_finished', runId, recordId: record.id, status: result.status, reason: result.reason });
      }
    } catch (err) {
      logError('agent-runtime', err);
      stop = 'internal_error';
    } finally {
      clearTimeout(timer);
      port.release(claim.claimId); // anything not acknowledged goes back to pending
      active = null;
    }

    for (const r of results) {
      db.prepare(
        `INSERT INTO agent_run_records (run_id, record_id, status, reason, summary, turns, tool_calls, verification_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        runId, r.recordId, r.status, r.reason, r.summary, r.turns, r.toolCalls,
        r.verification || r.coverage ? JSON.stringify({ ...(r.verification ?? {}), coverage: r.coverage ?? null }) : null,
      );
    }
    const processed = results.filter((r) => r.status === 'processed').length;
    const outcome: RunOutcome =
      stop ?? (processed === results.length ? 'completed' : processed > 0 ? 'partial' : results.some((r) => r.status === 'failed') ? 'partial' : 'no_progress');
    finishRunRow(runId, outcome, results, budget);
    events.emit({
      type: 'run_finished',
      runId,
      status: RUN_STATUS[outcome],
      outcome,
      costUsd: budget.used.costUsd,
      inputTokens: budget.used.inputTokens,
      outputTokens: budget.used.outputTokens,
    });
    return { runId, status: RUN_STATUS[outcome], outcome, records: results, usage: { ...budget.used } };
  }

  const runtime: AgentRuntime = {
    events,
    async runOnce(trigger) {
      if (busy) return null; // one run at a time; the trigger schedules a follow-up
      busy = runOnceInner(trigger);
      try {
        return await busy;
      } finally {
        busy = null;
      }
    },
    async drain(trigger) {
      const runs: RunResult[] = [];
      for (let i = 0; i < 10 && enabled; i++) {
        const run = await runtime.runOnce(trigger);
        if (!run) break;
        runs.push(run);
        if (run.outcome !== 'completed') break;
      }
      return runs;
    },
    cancel(runId) {
      if (!active || (runId && active.runId !== runId)) return false;
      active.controller.abort('cancelled');
      return true;
    },
    setEnabled(value) {
      enabled = value;
      if (!value) runtime.cancel();
      events.emit({ type: 'agent_enabled_changed', enabled: value });
    },
    status: () => ({
      enabled,
      providerMode: provider.mode,
      model: provider.model,
      activeRunId: active?.runId ?? null,
      limits: { ...config.budget, batchSize: config.batchSize, maxTurnsPerRecord: config.maxTurnsPerRecord },
      totalBudget: {
        capUsd: config.totalBudgetUsd ?? null,
        spentUsd: (db.prepare('SELECT COALESCE(SUM(cost_usd_estimate), 0) AS s FROM agent_runs').get() as { s: number }).s,
        priorSpendUsd: config.priorSpendUsd ?? 0,
      },
    }),
  };
  return runtime;
}
