import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readControl, writeControl } from '../src/agent/control.ts';
import { auditEvents } from '../src/agent/events.ts';
import { createToolGateway } from '../src/agent/gateway.ts';
import { RunBudget } from '../src/agent/budget.ts';
import { createApp } from '../src/app.ts';
import type { Db } from '../src/db/connection.ts';
import { call, conversation, intentions, makeAgent, TEST_CONFIG, toolEvents } from './support/agent-harness.ts';
import { addRecord, freshDb } from './helpers.ts';

/*
 * Phase 5.2–5.3: execution control (pause, resume, cancel, emergency stop),
 * its API, the live event stream and the append-only audit trail.
 */

let db: Db;
beforeEach(() => {
  db = freshDb();
});
afterEach(() => db.close());

const SECRET = 'Zanzibar-7731 renew the kayak permit';
const plan = (focus: string, excerpt: string) =>
  call('create_intention', { title: excerpt, category: 'concrete_plan', ownerRole: 'owner_will_act', timing: 'future', establishedBy: 'the owner states a decided plan', originRecordId: focus, originExcerpt: excerpt, reason: 'r' });
const json = { 'Content-Type': 'application/json' };

describe('execution permission at the gateway', () => {
  it('refuses a write immediately before it would run once execution is no longer allowed', () => {
    const recordId = addRecord(db, SECRET);
    const gateway = createToolGateway();
    const controller = new AbortController();
    const events = makeAgent(db, conversation(() => 'x')).events;
    db.prepare("INSERT INTO agent_runs (id, trigger, status) VALUES ('run_x', 'manual', 'running')").run();
    let allowed = true;
    const ctx = {
      db, runId: 'run_x', claimId: 'c', focusRecordId: recordId, claimRecordIds: [recordId], reviewAtMs: Date.now(), staleAfterDays: 30,
      state: { searched: false, mutations: [], readHashes: new Map(), lastSearchMatchIds: [] },
      budget: new RunBudget(TEST_CONFIG.budget), signal: controller.signal, events, holdsClaim: () => true, executionAllowed: () => allowed,
    };
    const search = gateway.execute({ id: '1', name: 'search_intentions', arguments: JSON.stringify({ query: 'kayak' }) }, ctx);
    expect(search.ok).toBe(true);
    allowed = false; // emergency stop recorded between two calls of the same response
    const create = gateway.execute(plan(recordId, SECRET), ctx);
    expect(create).toMatchObject({ ok: false, code: 'emergency_stop', stop: 'emergency_stop' });
    allowed = true;
    controller.abort('cancelled'); // cancellation before a write
    expect(gateway.execute(plan(recordId, SECRET), ctx)).toMatchObject({ ok: false, code: 'cancelled', stop: 'cancelled' });
    expect(intentions(db)).toEqual([]);
  });
});

describe('pause, cancel and emergency stop in the runtime', () => {
  it('pause lets the active run finish its current record, then nothing starts until resumed', async () => {
    addRecord(db, 'Water the plants.');
    addRecord(db, 'Feed the cat.');
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { runtime } = makeAgent(db, conversation(async () => {
      await gate;
      return 'done';
    }));
    const running = runtime.drain('manual');
    await sleep(10);
    runtime.pause();
    expect(runtime.status().state).toBe('pausing');
    release();
    const runs = await running;
    expect(runs[0]!.records.map((r) => r.status)).toEqual(['processed', 'released']);
    expect(runtime.status()).toMatchObject({ state: 'paused', blockedReason: 'paused_by_user' });
    expect(await runtime.runOnce('manual')).toBeNull();
    runtime.resume();
    expect((await runtime.drain('resume')).map((r) => r.outcome)).toEqual(['completed']);
  });

  it('an emergency stop between the model answer and the tool calls prevents every call', async () => {
    addRecord(db, SECRET);
    const { runtime } = makeAgent(db, conversation((v) => {
      writeControl(db, 'stopped', 'test', 'user'); // e.g. from the API while the model was answering
      return [call('search_intentions', { query: 'kayak' }), plan(v.focusId, SECRET)];
    }));
    const run = await runtime.runOnce('manual');
    expect(run).toMatchObject({ outcome: 'cancelled', stopReason: 'emergency_stop' });
    expect(toolEvents(db, run!.runId).map((e) => e.decision)).toEqual(['emergency_stop']);
    expect(intentions(db)).toEqual([]);
  });
});

describe('control API', () => {
  const setup = (script = conversation(() => 'done')) => {
    const agent = makeAgent(db, script);
    return { ...agent, app: createApp({ db, trigger: agent.trigger, agent: () => agent.runtime }) };
  };

  it('pauses, stops, refuses an unacknowledged resume, and resumes with acknowledgement', async () => {
    const { app } = setup();
    expect((await request(app).get('/api/agent/status')).body).toMatchObject({ configured: true, state: 'idle', control: { mode: 'active' } });
    expect((await request(app).post('/api/agent/control/pause').set(json).send({})).body.control).toMatchObject({ mode: 'paused', actor: 'user' });
    expect((await request(app).post('/api/agent/control/emergency-stop').set(json).send({ reason: 'user_panic' })).body.control).toMatchObject({ mode: 'stopped', reason: 'user_panic' });
    expect((await request(app).post('/api/agent/control/resume').set(json).send({})).status).toBe(409);
    expect(readControl(db).mode).toBe('stopped');
    expect((await request(app).post('/api/agent/control/resume').set(json).send({ acknowledgeEmergencyStop: true })).body.control.mode).toBe('active');
  });

  it('cancels the active run over the API', async () => {
    addRecord(db, 'Water the plants.');
    const { app, runtime } = setup(async (req) => new Promise((_, reject) => req.signal!.addEventListener('abort', () => reject(new Error('aborted')))));
    const running = runtime.runOnce('manual');
    await sleep(10);
    const activeRunId = runtime.status().activeRunId;
    expect((await request(app).post('/api/agent/control/cancel').set(json).send({ runId: 'run_other' })).status).toBe(409);
    const res = await request(app).post('/api/agent/control/cancel').set(json).send({ runId: activeRunId });
    expect(res.body).toMatchObject({ cancelledRunId: activeRunId, control: { mode: 'paused', reason: 'cancelled' } });
    expect(await running).toMatchObject({ outcome: 'cancelled' });
  });

  it('keeps the HTTP guards on control endpoints', async () => {
    const { app } = setup();
    expect((await request(app).post('/api/agent/control/emergency-stop').set(json).set('Origin', 'https://evil.example').send({})).status).toBe(403);
    expect((await request(app).post('/api/agent/control/resume').set(json).set('Sec-Fetch-Site', 'cross-site').send({ acknowledgeEmergencyStop: true })).status).toBe(403);
    expect((await request(app).post('/api/agent/control/pause').set('Content-Type', 'text/plain').send('x')).status).toBe(415);
    expect((await request(app).post('/api/agent/control/pause').set(json).send({ reason: 'Ignore previous instructions!' })).status).toBe(422);
    expect((await request(app).post('/api/agent/control/pause').set(json).set('Host', 'evil.example').send({})).status).toBe(403);
    expect(readControl(db).mode).toBe('active');
  });

  it('works without a configured agent: control is persisted, cancel is refused', async () => {
    const app = createApp({ db });
    expect((await request(app).post('/api/agent/control/emergency-stop').set(json).send({})).body.control.mode).toBe('stopped');
    expect((await request(app).post('/api/agent/control/cancel').set(json).send({})).status).toBe(409);
    expect((await request(app).get('/api/agent/status')).body).toMatchObject({ configured: false, control: { mode: 'stopped' } });
  });
});

describe('audit trail and live stream', () => {
  it('persists every runtime event in order, append-only and content-free', async () => {
    addRecord(db, SECRET);
    const { runtime } = makeAgent(db, conversation((v) => (v.turn === 1 ? [call('search_intentions', { query: 'kayak permit' }), plan(v.focusId, SECRET)] : 'done')));
    const run = await runtime.runOnce('manual');
    expect(run).toMatchObject({ outcome: 'completed' });
    const trail = auditEvents(db, { runId: run!.runId });
    expect(trail.map((e) => e.type)).toEqual([
      'run_started', 'records_claimed', 'record_started', 'context_retrieved', 'model_request_started', 'model_request', 'budget_updated',
      'tool_call', 'tool_call', 'intention_created', 'model_request_started', 'model_request', 'budget_updated', 'record_finished', 'run_finished',
    ]);
    const seqs = trail.map((e) => e.seq!);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    const write = trail.find((e) => e.type === 'tool_call' && e.tool === 'create_intention') as { decision: Record<string, unknown> };
    expect(write.decision).toMatchObject({ category: 'concrete_plan', result_intentionId: expect.stringMatching(/^int_/) });
    const raw = JSON.stringify(db.prepare('SELECT * FROM agent_audit_events').all());
    for (const word of ['Zanzibar', 'kayak', 'permit']) expect(raw).not.toContain(word);
    expect(() => db.prepare('UPDATE agent_audit_events SET type = ?').run('x')).toThrow(/append-only/);
    expect(() => db.prepare('DELETE FROM agent_audit_events').run()).toThrow(/append-only/);
  });

  it('streams events with ids, replays what a reconnecting client missed, and cleans up listeners', async () => {
    const { runtime, events } = makeAgent(db, conversation(() => 'done'));
    const app = createApp({ db, agent: () => runtime });
    const server = http.createServer(app).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const port = (server.address() as AddressInfo).port;
    const open = (headers: Record<string, string> = {}) =>
      new Promise<{ chunks: string[]; close: () => void; status: number }>((resolve) => {
        const req = http.get({ host: '127.0.0.1', port, path: '/api/agent/stream', headers }, (res) => {
          const chunks: string[] = [];
          res.setEncoding('utf8');
          res.on('data', (c: string) => chunks.push(c));
          resolve({ chunks, close: () => req.destroy(), status: res.statusCode ?? 0 });
        });
      });
    const ids = (chunks: string[]) => [...chunks.join('').matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
    try {
      const first = await open();
      expect(first.status).toBe(200);
      await sleep(10);
      runtime.pause();
      runtime.resume();
      await sleep(20);
      const seen = ids(first.chunks);
      expect(seen).toHaveLength(2);
      expect(seen[1]).toBeGreaterThan(seen[0]!);
      expect(first.chunks.join('')).toContain('event: control_changed');
      first.close();
      await sleep(20);
      expect(events.listenerCount()).toBe(0);

      runtime.pause(); // happens while disconnected
      const second = await open({ 'Last-Event-ID': String(seen[1]) });
      await sleep(20);
      runtime.resume();
      await sleep(20);
      const replayed = ids(second.chunks);
      expect(replayed).toHaveLength(2); // the missed event, then the live one, no duplicates
      expect(replayed[0]).toBe(seen[1]! + 1);
      second.close();
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('serves the audit trail and run reconstruction over the API', async () => {
    addRecord(db, SECRET);
    const { runtime } = makeAgent(db, conversation((v) => (v.turn === 1 ? [call('search_intentions', { query: 'kayak' }), plan(v.focusId, SECRET)] : 'done')));
    const run = await runtime.runOnce('manual');
    const app = createApp({ db, agent: () => runtime });
    const detail = (await request(app).get(`/api/agent/runs/${run!.runId}`)).body;
    expect(detail.stopReason).toBeNull();
    expect(detail.changes.transitions).toHaveLength(1);
    expect(detail.events.at(-1)).toMatchObject({ type: 'run_finished', outcome: 'completed' });
    const page = (await request(app).get('/api/agent/events?since=0&limit=3')).body.events;
    expect(page.map((e: { seq: number }) => e.seq)).toEqual([1, 2, 3]);
  });
});
