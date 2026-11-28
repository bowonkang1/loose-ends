import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Db, migrate, openDatabase } from '../src/db/connection.ts';
import { ingestBatch } from '../src/services/ingestion.ts';
import {
  claimRecords,
  completeClaim,
  failClaimedRecord,
  QUEUE_LIMITS,
  queueCounts,
  recoverExpired,
  releaseClaim,
} from '../src/services/queue.ts';
import { ingestRecord } from '../src/services/records.ts';
import { freshDb } from './helpers.ts';

const T0 = Date.parse('2026-11-20T10:00:00.000Z');
const add = (db: Db, n: number) =>
  Array.from({ length: n }, (_, i) => ingestRecord(db, { sourceType: 'note', sourceRef: `q/${i}`, content: `note ${i}` }).id);
const statusOf = (db: Db, recordId: string) =>
  (db.prepare('SELECT status, attempts FROM record_queue WHERE record_id = ?').get(recordId) as { status: string; attempts: number });

let db: Db;
beforeEach(() => {
  db = freshDb();
});
afterEach(() => db.close());

describe('queue registration', () => {
  it('queues each newly stored record once, atomically with storage', () => {
    const first = ingestRecord(db, { sourceType: 'note', sourceRef: 'n1', content: 'c' });
    const again = ingestRecord(db, { sourceType: 'note', sourceRef: 'n1', content: 'c' });
    expect(first).toMatchObject({ created: true, queued: true });
    expect(again).toMatchObject({ id: first.id, created: false, queued: false });
    expect(queueCounts(db)).toEqual({ pending: 1, processing: 0, processed: 0, failed: 0 });
  });

  it('rolls back every record and queue entry if any record in a batch fails', () => {
    const good = { input: { sourceType: 'note' as const, sourceRef: 'ok', content: 'fine' }, source: { adapter: 'internal' as const } };
    const bad = { input: { sourceType: 'note' as const, sourceRef: '', content: 'x' }, source: { adapter: 'internal' as const } };
    expect(() => ingestBatch(db, 'internal', [good, bad])).toThrow(/Invalid input/);
    expect(db.prepare('SELECT COUNT(*) AS n FROM records').get()).toEqual({ n: 0 });
    expect(queueCounts(db).pending).toBe(0);
  });

  it('queues records that were stored before the queue existed', () => {
    const legacy = openDatabase(':memory:');
    migrate(legacy, 2);
    legacy.exec("INSERT INTO records (id, source_type, source_ref, content, content_hash) VALUES ('old', 'note', 'legacy:1', 'c', 'h')");
    migrate(legacy);
    expect(legacy.prepare('SELECT record_id, status, attempts FROM record_queue').all()).toEqual([
      { record_id: 'old', status: 'pending', attempts: 0 },
    ]);
    expect(legacy.prepare('SELECT source_adapter FROM records').get()).toEqual({ source_adapter: 'legacy' });
    legacy.close();
  });

  it('cannot delete queue entries', () => {
    add(db, 1);
    expect(() => db.prepare('DELETE FROM record_queue').run()).toThrow(/cannot be deleted/);
  });
});

describe('claims', () => {
  it('claims oldest first, bounded per claim and in flight', () => {
    const ids = add(db, 60);
    const c1 = claimRecords(db, { workerId: 'w1', limit: 1000, now: T0 });
    expect(c1.entries.map((e) => e.recordId)).toEqual(ids.slice(0, QUEUE_LIMITS.maxClaim));
    expect(c1.entries.every((e) => e.attempts === 1)).toBe(true);
    claimRecords(db, { workerId: 'w2', limit: 25, now: T0 });
    const c3 = claimRecords(db, { workerId: 'w3', limit: 25, now: T0 });
    expect(c3.entries).toEqual([]); // 50 already in flight
    expect(queueCounts(db)).toMatchObject({ pending: 10, processing: 50 });
  });

  it('never marks records processed until the holder completes the claim', () => {
    const [id] = add(db, 1);
    const claim = claimRecords(db, { workerId: 'w', now: T0 });
    expect(statusOf(db, id!).status).toBe('processing');
    expect(() => completeClaim(db, { claimId: 'clm_bogus' })).toThrow(/holds no entries/);
    expect(completeClaim(db, { claimId: claim.claimId, now: T0 + 1 })).toEqual({ processed: 1 });
    expect(statusOf(db, id!).status).toBe('processed');
    expect(() => completeClaim(db, { claimId: claim.claimId })).toThrow(/stale_claim|holds no entries/);
  });

  it('retries failures a bounded number of times, then marks them failed', () => {
    const [id] = add(db, 1);
    for (let attempt = 1; attempt <= QUEUE_LIMITS.maxAttempts; attempt++) {
      const claim = claimRecords(db, { workerId: 'w', now: T0 + attempt });
      expect(claim.entries[0]?.attempts).toBe(attempt);
      const { status } = failClaimedRecord(db, { claimId: claim.claimId, recordId: id!, errorCode: 'reasoning_failed' });
      expect(status).toBe(attempt < QUEUE_LIMITS.maxAttempts ? 'pending' : 'failed');
    }
    expect(claimRecords(db, { workerId: 'w', now: T0 + 10 }).entries).toEqual([]);
    expect(() => failClaimedRecord(db, { claimId: 'x', recordId: id!, errorCode: 'Bad Code!' })).toThrow(/snake_case/);
  });

  it('releases a claim without spending an attempt', () => {
    const [id] = add(db, 1);
    const claim = claimRecords(db, { workerId: 'w', now: T0 });
    expect(releaseClaim(db, { claimId: claim.claimId })).toEqual({ released: 1 });
    expect(statusOf(db, id!)).toEqual({ status: 'pending', attempts: 0 });
  });
});

describe('interrupted processing', () => {
  it('recovers expired leases on the next claim and rejects the stale holder', () => {
    const [id] = add(db, 1);
    const stale = claimRecords(db, { workerId: 'crashed', leaseMs: 60_000, now: T0 });
    expect(claimRecords(db, { workerId: 'w2', now: T0 + 30_000 }).entries).toEqual([]); // lease still valid
    const fresh = claimRecords(db, { workerId: 'w2', now: T0 + 61_000 });
    expect(fresh.entries.map((e) => e.recordId)).toEqual([id]);
    expect(fresh.entries[0]?.attempts).toBe(2);
    expect(() => completeClaim(db, { claimId: stale.claimId })).toThrow(/holds no entries/);
    expect(completeClaim(db, { claimId: fresh.claimId })).toEqual({ processed: 1 });
  });

  it('fails a record whose lease keeps expiring once attempts are exhausted', () => {
    const [id] = add(db, 1);
    let t = T0;
    for (let i = 0; i < QUEUE_LIMITS.maxAttempts; i++) {
      claimRecords(db, { workerId: 'w', leaseMs: 1_000, now: t });
      t += 2_000;
    }
    expect(recoverExpired(db, { now: t })).toEqual({ requeued: 0, failed: 1 });
    expect(db.prepare('SELECT status, last_error FROM record_queue WHERE record_id = ?').get(id)).toEqual({
      status: 'failed',
      last_error: 'lease_expired_max_attempts',
    });
  });
});

describe('persistence across restarts', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'loose-ends-queue-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('keeps pending work and recovers claims abandoned by a crashed process', () => {
    const file = path.join(dir, 'q.db');
    const a = openDatabase(file);
    migrate(a);
    const ids = add(a, 3);
    claimRecords(a, { workerId: 'before-crash', limit: 2, now: T0 });
    a.close(); // the process "dies" holding a claim

    const b = openDatabase(file);
    migrate(b);
    expect(queueCounts(b)).toMatchObject({ pending: 1, processing: 2 });
    expect(recoverExpired(b, { all: true })).toEqual({ requeued: 2, failed: 0 });
    const claim = claimRecords(b, { workerId: 'after-restart', limit: 10 });
    expect(claim.entries.map((e) => e.recordId)).toEqual(ids);
    b.close();
  });

  it('never hands the same record to two concurrent workers', async () => {
    const file = path.join(dir, 'concurrent.db');
    const setup = openDatabase(file);
    migrate(setup);
    const ids = add(setup, 120);
    setup.close();

    const barrier = new SharedArrayBuffer(4);
    const workers = ['w1', 'w2', 'w3', 'w4'].map((workerId) => {
      const w = new Worker(new URL('./support/claim-worker.ts', import.meta.url), { workerData: { file, workerId, barrier } });
      const ready = new Promise<void>((resolve, reject) => {
        w.once('message', () => resolve());
        w.once('error', reject);
      });
      const done = ready.then(
        () =>
          new Promise<string[]>((resolve, reject) => {
            w.once('message', (m: { got: string[] }) => resolve(m.got));
            w.once('error', reject);
          }),
      );
      return { ready, done };
    });
    await Promise.all(workers.map((w) => w.ready));
    Atomics.store(new Int32Array(barrier), 0, 1);
    Atomics.notify(new Int32Array(barrier), 0);
    const results = await Promise.all(workers.map((w) => w.done));
    const all = results.flat();
    expect(all.length).toBe(ids.length);
    expect(new Set(all).size).toBe(ids.length);
    expect(results.filter((r) => r.length > 0).length).toBeGreaterThan(1); // work was actually shared

    const check = openDatabase(file);
    expect(queueCounts(check)).toEqual({ pending: 0, processing: 0, processed: 120, failed: 0 });
    check.close();
  });
});
