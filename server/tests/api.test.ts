import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { type Db, migrate, openDatabase } from '../src/db/connection.ts';
import { createAgentTrigger } from '../src/services/agent-trigger.ts';
import { deliverNextBatch } from '../src/services/demo.ts';
import { applyIntentionChange, createIntention } from '../src/services/intentions.ts';
import { loadSyntheticDataset } from '../src/sources/synthetic.ts';
import { count, freshDb } from './helpers.ts';
import { loadExpectedOutcomes } from './support/expected-outcomes.ts';

const record = (ref: string, extra: Record<string, unknown> = {}) => ({
  sourceType: 'note',
  sourceRef: ref,
  occurredAt: '2026-11-21T09:00:00-08:00',
  content: `Book the car service before the trip (${ref}).`,
  ...extra,
});

let db: Db;
let notified: string[];
let app: ReturnType<typeof createApp>;
beforeEach(() => {
  db = freshDb();
  notified = [];
  const trigger = createAgentTrigger();
  const notify = trigger.notify;
  trigger.notify = (reason) => {
    notified.push(reason);
    notify(reason);
  };
  app = createApp({ db, trigger });
});
afterEach(() => db.close());

const post = (url: string, body: unknown = {}) => request(app).post(url).set('Content-Type', 'application/json').send(JSON.stringify(body));

describe('POST /api/records', () => {
  it('stores untrusted records, queues them, and wakes the agent trigger', async () => {
    const res = await post('/api/records', record('api:car-service', { metadata: { from_app: 'notes-export' } }));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ adapter: 'api', received: 1, created: 1, duplicates: 0, queued: 1 });
    expect(notified).toEqual(['api']);

    const detail = await request(app).get(`/api/records/${res.body.items[0].recordId}`);
    expect(detail.body).toMatchObject({
      reliability: 'unknown',
      isSynthetic: false,
      occurredAt: '2026-11-21T17:00:00.000Z',
      trusted: { adapter: 'api', provenance: { adapter: 'api', verification: 'none' } },
      untrusted: { metadata: { from_app: 'notes-export', occurred_at_original: '2026-11-21T09:00:00-08:00' } },
      queue: { status: 'pending', attempts: 0 },
    });
    expect(detail.body.ingestedAt).not.toBe(detail.body.occurredAt);
  });

  it('is idempotent on repeated delivery', async () => {
    const body = { records: [record('api:a'), record('api:b')] };
    expect((await post('/api/records', body)).body).toMatchObject({ created: 2, queued: 2 });
    const again = await post('/api/records', body);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ created: 0, duplicates: 2, queued: 0 });
    expect(notified).toEqual(['api']);
  });

  it('rejects malformed batches atomically, reporting field paths only', async () => {
    const res = await post('/api/records', { records: [record('api:ok'), { sourceType: 'note', sourceRef: 'api:bad', content: '' }] });
    expect(res.status).toBe(422);
    expect(res.body).toEqual({
      error: 'Invalid records',
      code: 'invalid_records',
      rejections: [{ index: 1, code: 'invalid_record', paths: ['content'] }],
    });
    expect(count(db, 'records')).toBe(0);
    expect((await post('/api/records', { records: [] })).body.code).toBe('empty');
    expect((await post('/api/records', [record('api:x')])).body.code).toBe('invalid_shape');
    expect((await post('/api/records', { records: Array.from({ length: 51 }, (_, i) => record(`api:${i}`)) })).body.code).toBe('too_many_records');
  });

  it.each([
    [{ reliability: 'high' }, 'server_assigned_field', ['reliability']],
    [{ isSynthetic: true }, 'server_assigned_field', ['isSynthetic']],
    [{ provenance: { connector: 'sandbox-mail' } }, 'server_assigned_field', ['provenance']],
    [{ metadata: { provenance: { connector: 'sandbox-mail', folder: 'sent', attachments: [] } } }, 'forged_provenance', ['metadata.provenance']],
  ])('rejects forged trust fields %j', async (extra, code, paths) => {
    const res = await post('/api/records', record('api:forged', extra));
    expect(res.status).toBe(422);
    expect(res.body.rejections).toEqual([{ index: 0, code, paths }]);
    expect(count(db, 'records')).toBe(0);
  });

  it('rejects oversized bodies and invalid timestamps', async () => {
    expect((await post('/api/records', record('api:big', { content: 'x'.repeat(300 * 1024) }))).status).toBe(413);
    expect((await post('/api/records', record('api:t', { occurredAt: '2026-02-30T00:00:00Z' }))).body.rejections[0].paths).toEqual(['occurredAt']);
  });
});

describe('browser-origin and host protection', () => {
  it('requires JSON for mutations, so a plain HTML form cannot post', async () => {
    const res = await request(app).post('/api/records').set('Content-Type', 'application/x-www-form-urlencoded').send('sourceType=note');
    expect(res.status).toBe(415);
    expect((await request(app).post('/api/demo/next-batch')).status).toBe(415);
  });

  it('refuses cross-site and unlisted origins, and allows the local client', async () => {
    expect((await post('/api/records', record('api:x')).set('Origin', 'https://evil.example.net')).status).toBe(403);
    expect((await post('/api/records', record('api:x')).set('Sec-Fetch-Site', 'cross-site')).status).toBe(403);
    expect((await post('/api/records', record('api:x')).set('Origin', 'http://127.0.0.1:5173')).status).toBe(201);
    expect(count(db, 'records')).toBe(1);
  });

  it('refuses non-loopback Host headers (DNS rebinding) on reads and writes', async () => {
    for (const host of ['evil.example.net', 'evil.example.net:3001', '192.168.1.20:3001']) {
      expect((await request(app).get('/api/records').set('Host', host)).status).toBe(403);
    }
    for (const host of ['127.0.0.1:3001', 'localhost:3001', '[::1]:3001']) {
      expect((await request(app).get('/api/records').set('Host', host)).status).toBe(200);
    }
  });
});

describe('read endpoints', () => {
  it('validates query parameters', async () => {
    expect((await request(app).get('/api/records?limit=1000')).status).toBe(422);
    expect((await request(app).get('/api/records?queueStatus=done')).status).toBe(422);
    expect((await request(app).get('/api/records?unexpected=1')).status).toBe(422);
    expect((await request(app).get('/api/records/rec_missing')).status).toBe(404);
    expect((await request(app).get('/api/intentions?status=open')).status).toBe(422);
  });

  it('lists records without content and filters by adapter and queue status', async () => {
    await post('/api/records', { records: [record('api:1'), record('api:2')] });
    const res = await request(app).get('/api/records?adapter=api&queueStatus=pending&limit=1');
    expect(res.body).toMatchObject({ total: 2, limit: 1, offset: 0 });
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].content).toBeUndefined();
    expect(res.body.items[0].untrusted).toBeUndefined();
  });

  it('serves intentions with conditions, evidence, transitions and tasks, and lists tasks', async () => {
    const id = (await post('/api/records', record('api:dentist', { content: 'Once the insurance card arrives, book the dentist.' }))).body.items[0].recordId;
    const { intentionId } = createIntention(db, {
      title: 'Book the dentist', actor: 'agent', reason: 'stated in note',
      origin: { recordId: id, excerpt: 'book the dentist' }, conditions: ['insurance card arrives'],
    });
    applyIntentionChange(db, {
      intentionId, actor: 'user', reason: 'reminder', expectedStatus: 'waiting', tasks: { create: [{ title: 'Watch the mail for the card' }] },
    });
    const list = await request(app).get('/api/intentions?status=waiting');
    expect(list.body.items.map((i: { id: string }) => i.id)).toEqual([intentionId]);
    const detail = await request(app).get(`/api/intentions/${intentionId}`);
    expect(detail.body).toMatchObject({ status: 'waiting', conditions: [{ status: 'unknown' }], evidence: [{ relation: 'origin', recordId: id }] });
    expect(detail.body.transitions).toHaveLength(1);
    expect(detail.body.tasks).toMatchObject([{ actionKind: 'local', status: 'proposed' }]);
    expect((await request(app).get(`/api/tasks?intentionId=${intentionId}`)).body.total).toBe(1);
    expect((await request(app).get('/api/intentions/int_missing')).status).toBe(404);
  });

  it('reports ingestion status', async () => {
    await post('/api/records', record('api:status'));
    const res = await request(app).get('/api/ingestion/status');
    expect(res.body).toMatchObject({
      records: { total: 1, byAdapter: { api: 1 } },
      queue: { pending: 1, processing: 0, processed: 0, failed: 0 },
      inbox: { watcher: null, files: { ingested: 0, rejected: 0 }, recentFiles: [] },
      demo: { dataset: 'noa-lindqvist', delivered: 0, total: 6, nextBatch: 'initial' },
      agentTrigger: { runnerRegistered: false, signals: 1 },
    });
  });
});

describe('POST /api/demo/next-batch', () => {
  const dataset = loadSyntheticDataset('noa-lindqvist');

  it('delivers every synthetic batch in order through the ingestion pipeline, then reports completion', async () => {
    const delivered: [string, number, number][] = [];
    for (const b of dataset.batches) {
      const res = await post('/api/demo/next-batch');
      expect(res.status).toBe(201);
      expect(res.body.batch).toBe(b.batch);
      delivered.push([res.body.batch, res.body.summary.created, res.body.summary.duplicates]);
    }
    expect(delivered).toEqual([['initial', 13, 0], ['b01', 5, 0], ['b02', 5, 0], ['b03', 6, 2], ['b04', 7, 0], ['b05', 5, 1]]);
    const done = await post('/api/demo/next-batch');
    expect(done.status).toBe(409);
    expect(done.body).toMatchObject({ code: 'demo_complete', progress: { delivered: 6, total: 6, nextBatch: null } });
    expect(count(db, 'records')).toBe(41);
    expect(notified.filter((r) => r === 'demo')).toHaveLength(6);
  });

  it('stores synthetic records with simulated, adapter-asserted provenance and untrusted headers', async () => {
    await post('/api/demo/next-batch');
    await post('/api/demo/next-batch');
    const { items } = (await request(app).get('/api/records?adapter=synthetic&limit=100')).body;
    const draft = items.find((r: { sourceRef: string }) => r.sourceRef.startsWith('mail-draft:'));
    const detail = (await request(app).get(`/api/records/${draft.id}`)).body;
    expect(detail.trusted).toEqual({
      adapter: 'synthetic',
      provenance: {
        adapter: 'synthetic', verification: 'simulated', dataset: 'noa-lindqvist', batch: 'b01',
        connector: 'sandbox-mail', folder: 'drafts', author_class: 'owner', thread_id: 't-juniper-onboarding', attachments: [],
      },
    });
    expect(detail.untrusted.metadata.provenance).toBeUndefined();
    expect(detail.untrusted.metadata.headers.subject).toBe('Revised onboarding mockups');
    expect(detail.reliability).toBe('high');
    expect(detail.isSynthetic).toBe(true);
  });

  it('never delivers the same batch twice under concurrent requests', async () => {
    const results = await Promise.all([1, 2, 3].map(() => post('/api/demo/next-batch')));
    expect(results.map((r) => r.body.batch).sort()).toEqual(['b01', 'b02', 'initial']);
  });

  it('exposes no evaluation data in demo responses', async () => {
    const expected = loadExpectedOutcomes('noa-lindqvist');
    const bodies: string[] = [];
    for (let i = 0; i < 7; i++) bodies.push(JSON.stringify((await post('/api/demo/next-batch')).body));
    const text = bodies.join('\n');
    expect(text).not.toMatch(/\bS\d{2}\b|expected|scenario/i);
    for (const i of expected.intentions) expect(text).not.toContain(i.key);
  });
});

describe('demo progress across restarts and connections', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'loose-ends-demo-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('resumes after a restart and never double-delivers across connections', async () => {
    const file = path.join(dir, 'demo.db');
    const first = openDatabase(file);
    migrate(first);
    const appA = createApp({ db: first });
    await request(appA).post('/api/demo/next-batch').set('Content-Type', 'application/json').send('{}');
    first.close(); // restart

    const a = openDatabase(file);
    const b = openDatabase(file);
    const data = loadSyntheticDataset('noa-lindqvist');
    const order = [deliverNextBatch(a, data), deliverNextBatch(b, data), deliverNextBatch(a, data)].map((d) => (d.done ? 'done' : d.batch));
    expect(order).toEqual(['b01', 'b02', 'b03']);
    a.close();
    b.close();
  });

  it('refuses dataset names that would escape the fixtures root', () => {
    expect(() => loadSyntheticDataset('../../evaluation/noa-lindqvist')).toThrow(/escapes the synthetic dataset root/);
  });
});
