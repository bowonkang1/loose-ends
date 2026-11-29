import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readControl } from '../src/agent/control.ts';
import { ProviderError } from '../src/agent/provider.ts';
import { createAgentRuntime } from '../src/agent/runtime.ts';
import type { Db } from '../src/db/connection.ts';
import { claimRecords, recoverExpired } from '../src/services/queue.ts';
import { call, conversation, intentions, makeAgent, queueRow, TEST_CONFIG } from './support/agent-harness.ts';
import { addRecord, freshDb } from './helpers.ts';

/*
 * Phase 5.0: execution reliability. Budget-aware processing, automatic bounded
 * continuation, and the stops after which nothing continues on its own.
 * Scripted models: these test the runtime, not model judgment.
 */

let db: Db;
beforeEach(() => {
  db = freshDb();
});
afterEach(() => db.close());

const add = (content: string) => addRecord(db, content);
const pendingCount = () => (db.prepare("SELECT COUNT(*) AS n FROM record_queue WHERE status = 'pending'").get() as { n: number }).n;
const hanging = (signals: AbortSignal[] = []) => (req: { signal?: AbortSignal }) =>
  new Promise<never>((_, reject) => {
    signals.push(req.signal!);
    req.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });
const plan = (focus: string, excerpt: string) =>
  call('create_intention', { title: excerpt, category: 'concrete_plan', ownerRole: 'owner_will_act', timing: 'future', establishedBy: 'the owner states a decided plan', originRecordId: focus, originExcerpt: excerpt, reason: 'r', whyNotExisting: 'no candidate is the same plan' });

describe('budget-aware processing', () => {
  it('does not start a record the run probably cannot afford, and continues it in a fresh bounded run', async () => {
    const ids = [add('Water the plants.'), add('Feed the cat.'), add('Call the bank.')];
    const { runtime, events, provider } = makeAgent(db, conversation(() => 'done', { inputTokens: 10_000, outputTokens: 0 }), { budget: { maxTokens: 25_000 } });
    const runs = await runtime.drain('manual');
    expect(runs.map((r) => [r.outcome, r.stopReason])).toEqual([['budget_exhausted', 'run_budget_reserve'], ['completed', null]]);
    // The third record was never started in the first run (no partial conversation, no spent attempt).
    expect(runs[0]!.records.map((r) => [r.status, r.reason, r.turns])).toEqual([['processed', null, 1], ['processed', null, 1], ['released', 'run_budget_reserve', 0]]);
    expect(runs[1]!.records.map((r) => r.recordId)).toEqual([ids[2]]);
    for (const id of ids) expect(queueRow(db, id)).toMatchObject({ status: 'processed', attempts: 1 });
    expect(provider.calls).toBe(3);
    expect(events.recent().filter((e) => e.type === 'continuation_scheduled')).toHaveLength(1);
    expect(db.prepare('SELECT stop_reason FROM agent_runs ORDER BY rowid').all()).toEqual([{ stop_reason: 'run_budget_reserve' }, { stop_reason: null }]);
  });

  it('fails a record that repeatedly exhausts a whole run budget instead of retrying it forever', async () => {
    const id = add('A record that needs many steps.');
    const { runtime, provider } = makeAgent(db, conversation(() => [call('list_new_records', {})]), { budget: { maxModelRequests: 2 } });
    const runs = await runtime.drain('manual');
    // Two mid-conversation budget releases, then the record is failed without further model requests until attempts run out.
    expect(runs.slice(0, 2).map((r) => r.records[0]!.reason)).toEqual(['budget_exhausted', 'budget_exhausted']);
    expect(runs.slice(2).every((r) => r.records[0]!.reason === 'exceeds_run_budget')).toBe(true);
    expect(provider.calls).toBe(4);
    expect(queueRow(db, id)).toMatchObject({ status: 'failed', lastError: 'exceeds_run_budget' });
    expect(runs.length).toBeLessThanOrEqual(5);
  });

  it('applies a safety margin to estimated cost before the cumulative cap', async () => {
    add('Water the plants.');
    add('Feed the cat.');
    const priced = conversation(() => 'done', { inputTokens: 10_000, outputTokens: 1_000 }); // ≈ $0.012 per request
    const loose = makeAgent(db, priced, { batchSize: 1, totalBudgetUsd: 0.03, costSafetyMargin: 1 });
    expect(await loose.runtime.runOnce('manual')).toMatchObject({ outcome: 'completed' });
    // $0.018 left at face value; with a 1.5x margin only $0.012, below one worst-case request (≈ $0.0135).
    const strict = makeAgent(db, priced, { batchSize: 1, totalBudgetUsd: 0.03, costSafetyMargin: 1.5 });
    expect(await strict.runtime.runOnce('manual')).toBeNull();
    expect(strict.provider.calls).toBe(0);
    expect(strict.runtime.status().totalBudget).toMatchObject({ safetyMargin: 1.5, remainingUsd: expect.any(Number) });
  });
});

describe('automatic continuation stops', () => {
  it('never continues after a cancellation, and stays paused until resumed', async () => {
    const ids = [add('Water the plants.'), add('Feed the cat.')];
    const { runtime, provider } = makeAgent(db, hanging());
    const draining = runtime.drain('manual');
    await sleep(20);
    expect(runtime.cancel()).toBe(true);
    const runs = await draining;
    expect(runs.map((r) => r.stopReason)).toEqual(['cancelled']);
    for (const id of ids) expect(queueRow(db, id)).toMatchObject({ status: 'pending', attempts: 0 });
    expect(readControl(db)).toMatchObject({ mode: 'paused', reason: 'cancelled' });
    expect(await runtime.drain('manual')).toEqual([]);
    expect(provider.calls).toBe(1);
  });

  it('never continues after an emergency stop; resuming requires an explicit acknowledgement', async () => {
    add('Water the plants.');
    const signals: AbortSignal[] = [];
    const { runtime } = makeAgent(db, hanging(signals));
    const draining = runtime.drain('manual');
    await sleep(20);
    expect(runtime.emergencyStop()).toBe(true);
    expect((await draining).map((r) => r.stopReason)).toEqual(['emergency_stop']);
    expect(signals[0]!.aborted).toBe(true); // the in-flight model request was aborted
    expect(runtime.status()).toMatchObject({ state: 'stopped', enabled: false });
    expect(runtime.resume()).toBe(false);
    expect(runtime.resume({ acknowledgeEmergencyStop: true })).toBe(true);
    expect(runtime.status().state).toBe('idle');
  });

  it('stops and reports a blocked reason when the cumulative budget is exhausted', async () => {
    add('Water the plants.');
    add('Feed the cat.');
    const { runtime, provider } = makeAgent(db, conversation(() => 'done', { inputTokens: 10_000, outputTokens: 1_000 }), { batchSize: 1, totalBudgetUsd: 0.02, costSafetyMargin: 1 });
    const runs = await runtime.drain('manual');
    expect(runs).toHaveLength(1);
    expect(provider.calls).toBe(1);
    expect(runtime.status()).toMatchObject({ state: 'blocked', blockedReason: 'total_budget_exhausted' });
    expect(pendingCount()).toBe(1);
    expect(await runtime.drain('manual')).toEqual([]); // no busy loop
    expect(provider.calls).toBe(1);
  });

  it('stops on a provider failure instead of retrying in a loop', async () => {
    add('Water the plants.');
    add('Feed the cat.');
    const { runtime, provider } = makeAgent(db, async () => {
      throw new ProviderError('auth_error', false);
    });
    const runs = await runtime.drain('manual');
    expect(runs.map((r) => r.stopReason)).toEqual(['provider_error']);
    expect(provider.calls).toBe(1);
    expect(runtime.status()).toMatchObject({ state: 'blocked', blockedReason: 'provider_error' });
    expect(pendingCount()).toBe(2);
  });

  it('does not chain runs that make no progress', async () => {
    add('Water the plants.');
    // The per-run cost cap cannot fit even one request: every run would release the record untouched.
    const { runtime, provider } = makeAgent(db, conversation(() => 'done'), { budget: { maxCostUsd: 0.000001 } });
    const runs = await runtime.drain('manual');
    expect(runs).toHaveLength(1);
    expect(runs[0]!.records[0]).toMatchObject({ status: 'released', turns: 0 });
    expect(provider.calls).toBe(0);
    expect(runtime.status()).toMatchObject({ state: 'blocked', blockedReason: 'no_progress' });
  });

  it('bounds the number of chained runs per wake-up', async () => {
    for (let i = 0; i < 6; i++) add(`Record ${i}.`);
    const { runtime } = makeAgent(db, conversation(() => 'done', { inputTokens: 10_000, outputTokens: 0 }), { budget: { maxTokens: 15_000 }, maxRunsPerDrain: 3 });
    const runs = await runtime.drain('manual');
    expect(runs).toHaveLength(3);
    expect(runtime.status()).toMatchObject({ state: 'blocked', blockedReason: 'continuation_limit' });
    expect(pendingCount()).toBe(3);
    expect(await runtime.drain('manual')).toHaveLength(3); // the next wake-up continues
  });
});

describe('overlap, restart recovery and idempotency', () => {
  it('runs at most one drain and one run at a time', async () => {
    add('Water the plants.');
    let inFlight = 0;
    let maxInFlight = 0;
    const { runtime } = makeAgent(db, async () => {
      maxInFlight = Math.max(maxInFlight, ++inFlight);
      await sleep(10);
      inFlight--;
      return { content: 'done', toolCalls: [], finishReason: 'stop', usage: { inputTokens: 0, outputTokens: 0 } };
    });
    const [a, b] = await Promise.all([runtime.drain('manual'), runtime.drain('manual')]);
    expect([a.length, b.length].sort()).toEqual([0, 1]);
    expect(maxInFlight).toBe(1);
  });

  it('recovers claims left by a crashed process and processes them once', async () => {
    const id = add('Water the plants.');
    claimRecords(db, { workerId: 'crashed', limit: 5, leaseMs: 60_000 }); // a process died holding the claim
    expect(queueRow(db, id).status).toBe('processing');
    expect(recoverExpired(db, { all: true })).toMatchObject({ requeued: 1 });
    const { runtime } = makeAgent(db, conversation(() => 'done'));
    expect((await runtime.drain('startup')).map((r) => r.outcome)).toEqual(['completed']);
    expect(queueRow(db, id).status).toBe('processed');
    expect(await runtime.drain('startup')).toEqual([]);
  });

  it('keeps committed changes of an interrupted record and does not duplicate them when it is processed again', async () => {
    add('I will repaint the fence on Saturday.');
    let cancelAfterWrite = true;
    const runtimeRef: { current: { cancel(): boolean } | null } = { current: null };
    const script = conversation((v) => {
      if (v.turn === 1) return [call('search_intentions', { query: 'repaint fence' }), plan(v.focusId, 'I will repaint the fence on Saturday.')];
      if (cancelAfterWrite) {
        cancelAfterWrite = false;
        runtimeRef.current!.cancel(); // interrupted after the write, before the record is finished
      }
      return 'done';
    });
    const first = makeAgent(db, script);
    runtimeRef.current = first.runtime;
    const run = await first.runtime.runOnce('manual');
    expect(run).toMatchObject({ stopReason: 'cancelled' });
    expect(run!.records[0]).toMatchObject({ status: 'released' });
    expect(intentions(db)).toHaveLength(1); // the committed creation is kept (it cannot be undone by cancelling)

    expect(first.runtime.resume()).toBe(true);
    const again = await first.runtime.runOnce('manual');
    expect(again).toMatchObject({ outcome: 'completed' });
    expect(intentions(db)).toHaveLength(1); // re-processing deduplicated the creation
  });

  it('records the stop reason and releases unfinished records without spending attempts after a pause', async () => {
    const ids = [add('Water the plants.'), add('Feed the cat.')];
    let runtimeRef: { pause(): void } | null = null;
    const { runtime } = makeAgent(db, conversation(() => {
      runtimeRef!.pause(); // pause arrives while the first record is being processed
      return 'done';
    }));
    runtimeRef = runtime;
    const runs = await runtime.drain('manual');
    expect(runs.map((r) => r.stopReason)).toEqual(['paused']);
    expect(runs[0]!.records.map((r) => r.status)).toEqual(['processed', 'released']); // the current record finished
    expect(queueRow(db, ids[1]!)).toMatchObject({ status: 'pending', attempts: 0 });
    expect(runtime.status().state).toBe('paused');
  });

  it('a second runtime on the same database sees the persisted control mode', async () => {
    add('Water the plants.');
    const first = makeAgent(db, conversation(() => 'done'));
    first.runtime.emergencyStop('test_stop');
    const second = createAgentRuntime({ db, port: first.port, provider: first.provider, config: TEST_CONFIG });
    expect(second.status()).toMatchObject({ state: 'stopped', control: { mode: 'stopped', reason: 'test_stop', actor: 'user' } });
    expect(await second.runOnce('manual')).toBeNull();
  });
});
