import { setTimeout as sleep } from 'node:timers/promises';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentPort } from '../src/agent/port.ts';
import { createApp } from '../src/app.ts';
import type { Db } from '../src/db/connection.ts';
import { createAgentTrigger } from '../src/services/agent-trigger.ts';
import { ingestRecord } from '../src/services/records.ts';
import { freshDb } from './helpers.ts';

let db: Db;
beforeEach(() => {
  db = freshDb();
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

describe('agent port', () => {
  it('claims records with trusted and untrusted fields kept apart, then completes them', () => {
    const trigger = createAgentTrigger();
    const port = createAgentPort(db, trigger);
    const { id } = ingestRecord(db, { sourceType: 'note', sourceRef: 'n', content: 'Pay the water bill', metadata: { note: 'x' } }, {
      adapter: 'internal',
      provenance: { adapter: 'internal', verification: 'none' },
    });
    expect(port.peekPending().map((e) => e.recordId)).toEqual([id]);

    const batch = port.claim({ workerId: 'agent-1', limit: 10 });
    expect(batch.records).toHaveLength(1);
    expect(batch.records[0]).toMatchObject({
      id,
      content: 'Pay the water bill',
      trusted: { adapter: 'internal', provenance: { verification: 'none' } },
      untrusted: { metadata: { note: 'x' } },
      queue: { status: 'processing', attempts: 1 },
    });
    expect(port.counts()).toMatchObject({ pending: 0, processing: 1 });
    expect(port.complete(batch.claimId)).toEqual({ processed: 1 });
    expect(port.claim({ workerId: 'agent-1' }).records).toEqual([]);
    expect(port.readRecords([id, 'rec_missing']).map((r) => r.id)).toEqual([id]);
  });

  it('supports failure reporting and release', () => {
    const port = createAgentPort(db, createAgentTrigger());
    const a = ingestRecord(db, { sourceType: 'note', sourceRef: 'a', content: 'a' }).id;
    const b = ingestRecord(db, { sourceType: 'note', sourceRef: 'b', content: 'b' }).id;
    const batch = port.claim({ workerId: 'agent-1' });
    expect(port.fail(batch.claimId, a, 'reasoning_failed')).toEqual({ status: 'pending' });
    expect(port.release(batch.claimId)).toEqual({ released: 1 });
    expect(port.counts()).toMatchObject({ pending: 2, processing: 0 });
    expect(port.claim({ workerId: 'agent-1' }).records.map((r) => r.id)).toEqual([a, b]);
  });
});

describe('agent trigger', () => {
  it('runs the registered runner when records are queued through the API', async () => {
    const trigger = createAgentTrigger({ debounceMs: 10 });
    const port = createAgentPort(db, trigger);
    const seen: string[] = [];
    port.onRecordsQueued(async () => {
      let batch = port.claim({ workerId: 'test-runner', limit: 5 });
      while (batch.records.length) {
        seen.push(...batch.records.map((r) => r.sourceRef));
        port.complete(batch.claimId);
        batch = port.claim({ workerId: 'test-runner', limit: 5 });
      }
    });
    const app = createApp({ db, trigger });
    await request(app)
      .post('/api/records')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ sourceType: 'note', sourceRef: 'api:wake', content: 'Renew the library card' }));
    await sleep(60);
    await trigger.close();
    expect(seen).toEqual(['api:wake']);
    expect(port.counts()).toMatchObject({ pending: 0, processed: 1 });
  });

  it('coalesces bursts into one run plus at most one follow-up, and survives runner errors', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const trigger = createAgentTrigger({ debounceMs: 5 });
    let runs = 0;
    let release!: () => void;
    trigger.setRunner(async () => {
      runs++;
      if (runs === 1) await new Promise<void>((r) => (release = r));
      if (runs === 2) throw new Error('boom with record text');
    });
    for (let i = 0; i < 5; i++) trigger.notify('burst');
    await sleep(20);
    expect(runs).toBe(1);
    for (let i = 0; i < 5; i++) trigger.notify('during-run');
    release();
    await sleep(30);
    expect(runs).toBe(2); // one follow-up for all signals that arrived mid-run
    expect(trigger.status()).toMatchObject({ running: false, lastRunError: 'Error', signals: 10 });
    trigger.notify('after-error');
    await sleep(20);
    expect(runs).toBe(3);
    await trigger.close();
  });

  it('only counts signals until a runner is registered', async () => {
    const trigger = createAgentTrigger({ debounceMs: 5 });
    trigger.notify('early');
    expect(trigger.status()).toMatchObject({ runnerRegistered: false, signals: 1, runs: 0 });
    let ran = false;
    trigger.setRunner(async () => {
      ran = true;
    });
    await sleep(20);
    expect(ran).toBe(true); // a runner registered later still sees records queued before it
    await trigger.close();
  });
});
