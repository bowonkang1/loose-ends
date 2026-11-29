import { setTimeout as sleep } from 'node:timers/promises';
import type { Db } from '../db/connection.ts';
import { newId } from '../db/ids.ts';
import { logError } from '../lib/log.ts';
import { parseInstant } from '../lib/time.ts';
import { QUEUE_LIMITS } from '../services/queue.ts';
import type { StoredRecord } from '../services/record-reader.ts';
import { type BudgetLimits, estimateTokens, RunBudget } from './budget.ts';
import { CONTEXT_LIMITS, retrieveCandidates } from './context.ts';
import { type ControlState, readControl, writeControl } from './control.ts';
import { type AgentEvents, type ControlMode, createAgentEvents } from './events.ts';
import { createToolGateway, type StopReason } from './gateway.ts';
import type { AgentPort } from './port.ts';
import { COVERAGE_REQUEST, coverageFixRequest, focusMessage, type OwnerIdentity, SYSTEM_PROMPT } from './prompt.ts';
import { AbortedError, type ChatMessage, type ModelProvider, type ModelResponse, ProviderError } from './provider.ts';
import { type ConversationState, recordEnvelope, toolSpecs } from './tools.ts';
import { type Verification, verifyOutcome } from './verify.ts';

/*
 * Bounded agent runtime. One run claims a small batch of queued records and
 * gives each record its own tool-calling conversation. The runtime fixes the
 * procedure (claim → context retrieval → per-record conversation → coverage
 * review → verify → acknowledge); the model decides which tools to call and
 * with what arguments.
 *
 * Acknowledgement is per record: processed only after the conversation ended
 * normally AND the deterministic postconditions passed; failed (retried later,
 * bounded) if the model misbehaved or verification failed; released (no
 * attempt spent) if the run stopped for reasons outside the record
 * (cancellation, pause, emergency stop, budget, timeout, provider outage, lost
 * claim). Changes already committed by a released record stay committed; the
 * record is processed again later, and the tools are idempotent (deduplicated
 * creation, no repeated transitions or evidence).
 *
 * Reliability (Phase 5.0):
 * - A run does not START a record it probably cannot finish: after the first
 *   record, the next one starts only if the run's remaining budget covers the
 *   average cost of the records already processed in this run. The rest are
 *   released and continue in a fresh run.
 * - drain() continues automatically with another bounded run while the stop was
 *   budget-related (run budget, timeout), progress was made, records are
 *   pending, the cumulative budget allows it, and the agent is active. It never
 *   continues after cancellation, pause, emergency stop, a provider failure or
 *   an exhausted cumulative budget, and runs at most `maxRunsPerDrain` times.
 * - A record released mid-conversation for budget reasons twice is failed
 *   (`exceeds_run_budget`) instead of being retried forever.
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
  /** Estimated costs are multiplied by this before they are compared with the cumulative cap (default 1.1). */
  costSafetyMargin?: number;
  /** Candidate intentions retrieved automatically per record (0 disables). Default 6. */
  contextCandidates?: number;
  /** Runs one drain may chain automatically. Default 10. */
  maxRunsPerDrain?: number;
  /** Mid-conversation budget releases after which a record is failed instead of retried. Default 2. */
  maxBudgetReleasesPerRecord?: number;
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

/** Why a run stopped before handling every claimed record. */
export type RunStopReason =
  | 'cancelled'
  | 'emergency_stop'
  | 'paused'
  | 'run_budget_reserve'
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
  contextCandidates?: string[];
}

export interface RunResult {
  runId: string;
  status: 'succeeded' | 'failed' | 'aborted';
  outcome: RunOutcome;
  stopReason: RunStopReason | null;
  records: RecordResult[];
  usage: RunBudget['used'];
}

export type AgentState = 'running' | 'pausing' | 'idle' | 'paused' | 'stopped' | 'blocked';

export interface AgentRuntimeStatus {
  /** True while the control mode is active (kept for compatibility). */
  enabled: boolean;
  state: AgentState;
  control: ControlState;
  /** Why processing cannot continue on its own (null when it can). */
  blockedReason: string | null;
  providerMode: string;
  model: string;
  activeRunId: string | null;
  activeRun: {
    runId: string;
    startedAt: string;
    recordIds: string[];
    currentRecordId: string | null;
    counts: { processed: number; failed: number; released: number };
    usage: RunBudget['used'];
    limits: { maxCostUsd: number; maxTokens: number };
  } | null;
  queue: Record<string, number>;
  limits: BudgetLimits & { batchSize: number; maxTurnsPerRecord: number };
  /** Cumulative cap across all runs (null: none), the estimated cost recorded so far, and what remains after the safety margin. */
  totalBudget: { capUsd: number | null; spentUsd: number; priorSpendUsd: number; safetyMargin: number; remainingUsd: number | null };
}

export interface AgentRuntime {
  /** Claim and process one batch. Resolves null when there was nothing to do or the agent may not run. */
  runOnce(trigger: string): Promise<RunResult | null>;
  /** Run bounded batches while processing can safely continue (see the header comment). */
  drain(trigger: string): Promise<RunResult[]>;
  /** Cancel the active run (optionally only if it matches runId) and pause, so nothing restarts on its own. Returns true if a run was signalled. */
  cancel(runId?: string): boolean;
  /** Pause: no new runs; an active run finishes its current record. */
  pause(reason?: string): void;
  /** Emergency stop: abort the active run (including its model request), refuse every further tool call and write, persist 'stopped'. */
  emergencyStop(reason?: string): boolean;
  /** Back to active. After an emergency stop the caller must acknowledge it explicitly. Returns false if refused. */
  resume(opts?: { acknowledgeEmergencyStop?: boolean }): boolean;
  /** Process shutdown: abort the active run without changing the persisted control mode. */
  shutdown(): void;
  /** Compatibility kill switch: false = emergency stop, true = acknowledged resume. */
  setEnabled(enabled: boolean): void;
  status(): AgentRuntimeStatus;
  events: AgentEvents;
}

const MAX_COVERAGE_REQUESTS = 2;

const TRIGGERS: Record<string, string> = { inbox: 'file_watch', api: 'api', demo: 'manual', startup: 'manual', manual: 'manual', schedule: 'schedule', continuation: 'manual', resume: 'manual' };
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
/** Stops after which drain() may continue with a fresh bounded run. */
const CONTINUABLE: ReadonlySet<RunStopReason | null> = new Set([null, 'run_budget_reserve', 'budget_exhausted', 'timed_out']);
const STOP_OUTCOME: Partial<Record<RunStopReason, RunOutcome>> = {
  cancelled: 'cancelled',
  emergency_stop: 'cancelled',
  run_budget_reserve: 'budget_exhausted',
  budget_exhausted: 'budget_exhausted',
  timed_out: 'timed_out',
  provider_error: 'provider_error',
  claim_lost: 'claim_lost',
  internal_error: 'internal_error',
};

type Released = { status: 'released'; reason: string; stop: RunStopReason };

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
  const margin = Math.max(1, config.costSafetyMargin ?? 1.1);
  const maxRunsPerDrain = config.maxRunsPerDrain ?? 10;
  const maxBudgetReleases = config.maxBudgetReleasesPerRecord ?? 2;
  const contextLimit = config.contextCandidates ?? CONTEXT_LIMITS.limit;
  const leaseMs = Math.min(QUEUE_LIMITS.maxLeaseMs, config.budget.maxRuntimeMs + 60_000);
  let active: {
    runId: string;
    controller: AbortController;
    startedAt: string;
    recordIds: string[];
    currentRecordId: string | null;
    results: RecordResult[];
    budget: RunBudget;
  } | null = null;
  let busy: Promise<RunResult | null> | null = null;
  let draining = false;
  let blockedReason: string | null = null;

  const mode = (): ControlMode => readControl(db).mode;
  const spentUsd = () => (db.prepare('SELECT COALESCE(SUM(cost_usd_estimate), 0) AS s FROM agent_runs').get() as { s: number }).s;
  /** What remains of the cumulative cap after the safety margin (null: no cap). */
  const remainingTotalUsd = (): number | null =>
    config.totalBudgetUsd === undefined ? null : config.totalBudgetUsd - margin * ((config.priorSpendUsd ?? 0) + spentUsd());

  function setControl(next: ControlMode, reason: string | null, actor: 'user' | 'system') {
    const previous = writeControl(db, next, reason, actor);
    if (previous.mode !== next || previous.reason !== reason) events.emit({ type: 'control_changed', mode: next, previousMode: previous.mode, reason, actor });
  }
  function block(reason: string, runId?: string) {
    blockedReason = reason;
    events.emit({ type: 'processing_blocked', reason, ...(runId ? { runId } : {}) });
  }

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
    const reason: RunStopReason = signal.reason === 'timeout' ? 'timed_out' : signal.reason === 'emergency_stop' ? 'emergency_stop' : 'cancelled';
    return { status: 'released', reason, stop: reason };
  };
  const stopFromGateway = (stop: StopReason): Released => ({ status: 'released', reason: stop, stop });

  async function processRecord(
    runId: string,
    claimId: string,
    record: StoredRecord,
    claimRecordIds: string[],
    budget: RunBudget,
    signal: AbortSignal,
  ): Promise<{ result: RecordResult; stop?: RunStopReason }> {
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
      executionAllowed: () => mode() !== 'stopped',
    };
    const context = retrieveCandidates(db, record, { limit: contextLimit, owner: config.owner ?? null });
    if (contextLimit > 0) {
      events.emit({ type: 'context_retrieved', runId, recordId: record.id, candidateIds: context.candidates.map((c) => c.id), considered: context.considered, chars: context.chars });
    }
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
          candidates: contextLimit > 0 ? context.candidates : undefined,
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
      contextCandidates: context.candidates.map((c) => c.id),
    });
    const release = (r: Released) => ({ result: done('released', r.reason), stop: r.stop });

    for (;;) {
      if (signal.aborted) return release(stopFromSignal(signal));
      if (mode() === 'stopped') return release({ status: 'released', reason: 'emergency_stop', stop: 'emergency_stop' });
      if (turns >= config.maxTurnsPerRecord) return { result: done('failed', 'turn_limit') };
      const estimatedInputTokens = estimateTokens({ messages, specs });
      const check = budget.checkModelRequest(estimatedInputTokens);
      if (!check.ok) return release({ status: 'released', reason: 'budget_exhausted', stop: check.reason === 'runtime' ? 'timed_out' : 'budget_exhausted' });

      events.emit({ type: 'model_request_started', runId, recordId: record.id, turn: turns + 1, estimatedInputTokens });
      const requestStartedAt = now();
      let response: ModelResponse;
      try {
        response = await callModel(messages, signal, budget);
      } catch (err) {
        const code = err instanceof AbortedError ? 'aborted' : err instanceof ProviderError ? err.code : 'provider_error';
        events.emit({ type: 'model_request_failed', runId, recordId: record.id, turn: turns + 1, code, durationMs: now() - requestStartedAt });
        if (err instanceof AbortedError) return release(stopFromSignal(signal));
        return release({ status: 'released', reason: err instanceof ProviderError ? err.code : 'provider_error', stop: 'provider_error' });
      }
      turns++;
      budget.recordModelUsage(response.usage);
      events.emit({
        type: 'model_request', runId, recordId: record.id, turn: turns, ...response.usage, toolCalls: response.toolCalls.length,
        durationMs: now() - requestStartedAt, finishReason: response.finishReason,
      });
      const total = remainingTotalUsd();
      events.emit({
        type: 'budget_updated', runId, used: { ...budget.used },
        remainingRunUsd: Number((budget.limits.maxCostUsd - budget.used.costUsd).toFixed(6)),
        remainingTotalUsd: total === null ? null : Number((total - margin * budget.used.costUsd).toFixed(6)),
      });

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
        if (coverageOn) events.emit({ type: 'coverage_reviewed', runId, recordId: record.id, ...coverageOutcome() });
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

  function finishRunRow(runId: string, outcome: RunOutcome, stopReason: RunStopReason | null, records: RecordResult[], budget: RunBudget) {
    const counts = { processed: 0, failed: 0, released: 0 };
    for (const r of records) counts[r.status]++;
    db.prepare(
      `UPDATE agent_runs SET status = ?, outcome = ?, stop_reason = ?, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), summary = ?, error = ?,
         usage_json = ?, cost_usd_estimate = ?
       WHERE id = ?`,
    ).run(
      RUN_STATUS[outcome],
      outcome,
      stopReason,
      `${counts.processed} processed, ${counts.failed} failed, ${counts.released} released`,
      outcome === 'completed' ? null : outcome,
      JSON.stringify(budget.used),
      budget.used.costUsd,
      runId,
    );
    return counts;
  }

  /** Per-run budget, capped by what remains of the cumulative budget (after the margin); null if not even one request fits. */
  function runBudgetLimits(): BudgetLimits | null {
    const remaining = remainingTotalUsd();
    if (remaining === null) return config.budget;
    const probe = new RunBudget(config.budget, now);
    const oneRequest = margin * probe.cost({ inputTokens: 8_000, outputTokens: config.budget.maxOutputTokens });
    if (remaining < oneRequest) return null;
    return { ...config.budget, maxCostUsd: Math.min(config.budget.maxCostUsd, remaining / margin) };
  }

  /** Mid-conversation budget/timeout releases this record already had (persisted run history). */
  const budgetReleases = (recordId: string) =>
    (db
      .prepare(`SELECT COUNT(*) AS n FROM agent_run_records WHERE record_id = ? AND status = 'released' AND reason IN ('budget_exhausted', 'timed_out') AND turns > 0`)
      .get(recordId) as { n: number }).n;

  /** Would the run's remaining budget cover one more record like those already processed in it? */
  function affordsAnotherRecord(budget: RunBudget, results: RecordResult[]): boolean {
    const worked = results.filter((r) => r.turns > 0).length;
    if (!worked) return true;
    const u = budget.used;
    const l = budget.limits;
    const avg = (x: number) => x / worked;
    return (
      u.inputTokens + u.outputTokens + avg(u.inputTokens + u.outputTokens) <= l.maxTokens &&
      u.costUsd + avg(u.costUsd) <= l.maxCostUsd &&
      u.modelRequests + avg(u.modelRequests) <= l.maxModelRequests &&
      u.toolCalls + avg(u.toolCalls) <= l.maxToolCalls &&
      budget.remainingMs() >= avg(l.maxRuntimeMs - budget.remainingMs())
    );
  }

  async function runOnceInner(trigger: string): Promise<RunResult | null> {
    if (mode() !== 'active') return null;
    const limits = runBudgetLimits();
    if (!limits) {
      events.emit({ type: 'budget_exhausted', scope: 'total', totalBudgetUsd: config.totalBudgetUsd ?? 0, remainingUsd: remainingTotalUsd() ?? undefined });
      if (port.counts().pending > 0) block('total_budget_exhausted');
      return null;
    }
    const claim = port.claim({ workerId, limit: config.batchSize, leaseMs });
    if (!claim.records.length) return null;

    const runId = newId('agentRun');
    const recordIds = claim.records.map((r) => r.id);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort('timeout'), config.budget.maxRuntimeMs);
    const budget = new RunBudget(limits, now);
    const results: RecordResult[] = [];
    const runStartedAt = now();
    active = { runId, controller, startedAt: new Date(runStartedAt).toISOString(), recordIds, currentRecordId: null, results, budget };
    let stop: RunStopReason | undefined;
    const skip = (record: StoredRecord, reason: string) =>
      results.push({ recordId: record.id, status: 'released', reason, summary: null, turns: 0, toolCalls: 0, verification: null });

    startRunRow(runId, trigger, recordIds);
    events.emit({ type: 'run_started', runId, trigger, recordIds, providerMode: provider.mode, model: provider.model });
    events.emit({ type: 'records_claimed', runId, claimId: claim.claimId, recordIds });
    try {
      for (const record of claim.records) {
        if (!stop) {
          // Control is checked before every record: pause lets the current record finish, then stops.
          const m = mode();
          if (m === 'stopped') stop = 'emergency_stop';
          else if (m === 'paused') stop = 'paused';
          else if (controller.signal.aborted) stop = stopFromSignal(controller.signal).stop;
          else if (!affordsAnotherRecord(budget, results)) stop = 'run_budget_reserve';
        }
        if (stop) {
          skip(record, stop);
          continue;
        }
        if (port.renew(claim.claimId, leaseMs).renewed === 0 || !port.holds(claim.claimId, record.id)) {
          stop = 'claim_lost';
          skip(record, 'claim_lost');
          continue;
        }
        if (budgetReleases(record.id) >= maxBudgetReleases) {
          // Bounded: the record alone has repeatedly exceeded a full run budget.
          port.fail(claim.claimId, record.id, 'exceeds_run_budget');
          results.push({ recordId: record.id, status: 'failed', reason: 'exceeds_run_budget', summary: null, turns: 0, toolCalls: 0, verification: null });
          events.emit({ type: 'record_finished', runId, recordId: record.id, status: 'failed', reason: 'exceeds_run_budget' });
          continue;
        }
        active.currentRecordId = record.id;
        events.emit({ type: 'record_started', runId, recordId: record.id });
        const { result, stop: recordStop } = await processRecord(runId, claim.claimId, record, recordIds, budget, controller.signal);
        stop = recordStop;
        active.currentRecordId = null;

        // Acknowledge only what this claim still holds, and nothing after a stop; a lost claim authorizes nothing.
        if (result.status === 'processed' && controller.signal.aborted) {
          result.status = 'released';
          result.reason = stopFromSignal(controller.signal).reason;
          stop ??= stopFromSignal(controller.signal).stop;
        } else if (result.status === 'processed' && port.holds(claim.claimId, record.id)) {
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
        r.verification || r.coverage
          ? JSON.stringify({ ...(r.verification ?? {}), coverage: r.coverage ?? null, contextCandidates: r.contextCandidates ?? [] })
          : null,
      );
    }
    const processed = results.filter((r) => r.status === 'processed').length;
    const counted: RunOutcome =
      processed === results.length ? 'completed' : processed > 0 ? 'partial' : results.some((r) => r.status === 'failed') ? 'partial' : 'no_progress';
    const outcome: RunOutcome = (stop && STOP_OUTCOME[stop]) || counted;
    const counts = finishRunRow(runId, outcome, stop ?? null, results, budget);
    events.emit({
      type: 'run_finished',
      runId,
      status: RUN_STATUS[outcome],
      outcome,
      stopReason: stop ?? null,
      costUsd: budget.used.costUsd,
      inputTokens: budget.used.inputTokens,
      outputTokens: budget.used.outputTokens,
      durationMs: now() - runStartedAt,
      counts,
    });
    return { runId, status: RUN_STATUS[outcome], outcome, stopReason: stop ?? null, records: results, usage: { ...budget.used } };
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
      if (draining) return []; // one drain at a time; the trigger coalesces signals
      draining = true;
      const runs: RunResult[] = [];
      try {
        if (mode() === 'active') blockedReason = null;
        for (let i = 0; i < maxRunsPerDrain; i++) {
          if (mode() !== 'active') break;
          const run = await runtime.runOnce(i === 0 ? trigger : 'continuation');
          if (!run) break;
          runs.push(run);
          if (!CONTINUABLE.has(run.stopReason)) {
            if (run.stopReason === 'provider_error' || run.stopReason === 'internal_error' || run.stopReason === 'claim_lost') block(run.stopReason, run.runId);
            break;
          }
          const pending = port.counts().pending;
          if (!pending) break;
          // Progress means a record was handled or at least worked on; otherwise continuing would only repeat the same stop.
          const progressed = run.records.some((r) => r.status !== 'released' || r.turns > 0);
          if (!progressed) {
            block('no_progress', run.runId);
            break;
          }
          if (i === maxRunsPerDrain - 1) {
            block('continuation_limit', run.runId);
            break;
          }
          events.emit({ type: 'continuation_scheduled', previousRunId: run.runId, reason: run.stopReason ?? 'more_pending', pending });
        }
      } finally {
        draining = false;
      }
      return runs;
    },
    cancel(runId) {
      if (runId && active?.runId !== runId) return false;
      setControl('paused', 'cancelled', 'user');
      if (!active) return false;
      active.controller.abort('cancelled');
      return true;
    },
    shutdown() {
      active?.controller.abort('shutdown');
    },
    pause(reason = 'paused_by_user') {
      setControl('paused', reason, 'user');
    },
    emergencyStop(reason = 'emergency_stop') {
      setControl('stopped', reason, 'user');
      if (!active) return false;
      active.controller.abort('emergency_stop');
      return true;
    },
    resume(opts = {}) {
      const current = readControl(db);
      if (current.mode === 'stopped' && !opts.acknowledgeEmergencyStop) return false;
      blockedReason = null;
      setControl('active', null, 'user');
      return true;
    },
    setEnabled(value) {
      if (value) runtime.resume({ acknowledgeEmergencyStop: true });
      else runtime.emergencyStop('kill_switch');
      events.emit({ type: 'agent_enabled_changed', enabled: value });
    },
    status() {
      const control = readControl(db);
      const remaining = remainingTotalUsd();
      const state: AgentState =
        control.mode === 'stopped'
          ? 'stopped'
          : active
            ? control.mode === 'paused'
              ? 'pausing'
              : 'running'
            : control.mode === 'paused'
              ? 'paused'
              : blockedReason
                ? 'blocked'
                : 'idle';
      const counts = { processed: 0, failed: 0, released: 0 };
      for (const r of active?.results ?? []) counts[r.status]++;
      return {
        enabled: control.mode === 'active',
        state,
        control,
        blockedReason: control.mode === 'paused' ? (control.reason ?? 'paused') : control.mode === 'stopped' ? (control.reason ?? 'emergency_stop') : blockedReason,
        providerMode: provider.mode,
        model: provider.model,
        activeRunId: active?.runId ?? null,
        activeRun: active
          ? {
              runId: active.runId,
              startedAt: active.startedAt,
              recordIds: active.recordIds,
              currentRecordId: active.currentRecordId,
              counts,
              usage: { ...active.budget.used },
              limits: { maxCostUsd: active.budget.limits.maxCostUsd, maxTokens: active.budget.limits.maxTokens },
            }
          : null,
        queue: port.counts(),
        limits: { ...config.budget, batchSize: config.batchSize, maxTurnsPerRecord: config.maxTurnsPerRecord },
        totalBudget: {
          capUsd: config.totalBudgetUsd ?? null,
          spentUsd: spentUsd(),
          priorSpendUsd: config.priorSpendUsd ?? 0,
          safetyMargin: margin,
          remainingUsd: remaining === null ? null : Number(Math.max(0, remaining).toFixed(6)),
        },
      };
    },
  };
  return runtime;
}
