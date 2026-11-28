import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../src/config/env.ts';
import type { Db } from '../src/db/connection.ts';
import { queueCounts } from '../src/services/queue.ts';
import { getStoredRecord } from '../src/services/record-reader.ts';
import { InboxProcessor, resolveInboxDir, startInboxWatcher } from '../src/sources/inbox.ts';
import { count, freshDb } from './helpers.ts';

const note = (ref: string, extra: Record<string, unknown> = {}) => ({
  sourceType: 'note',
  sourceRef: ref,
  occurredAt: '2026-11-20T08:15:00-08:00',
  content: `Remember to water the fern (${ref}).`,
  ...extra,
});

let root: string;
let inbox: string;
let db: Db;
let processor: InboxProcessor;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'loose-ends-inbox-'));
  mkdirSync(path.join(root, 'elsewhere-repo'));
  inbox = resolveInboxDir(path.join(root, 'inbox'), path.join(root, 'elsewhere-repo'));
  db = freshDb();
  processor = new InboxProcessor(db, inbox, { parseRetryMs: 150 });
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const put = (name: string, body: unknown) => {
  const file = path.join(inbox, name);
  writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
  return file;
};

describe('inbox file processing', () => {
  it('stores a valid file as untrusted records, queues them, and leaves the file untouched', async () => {
    const file = put('groceries.json', note('inbox:groceries'));
    const before = { bytes: readFileSync(file), mtime: statSync(file).mtimeMs };

    const result = await processor.processFile(file);
    expect(result).toMatchObject({ status: 'ingested', summary: { created: 1, queued: 1 } });
    const id = result.status === 'ingested' ? result.summary.items[0]!.recordId : '';
    const rec = getStoredRecord(db, id)!;
    expect(rec.reliability).toBe('unknown');
    expect(rec.isSynthetic).toBe(false);
    expect(rec.occurredAt).toBe('2026-11-20T16:15:00.000Z');
    expect(rec.trusted).toEqual({
      adapter: 'inbox',
      provenance: { adapter: 'inbox', verification: 'none', file: 'groceries.json', file_sha256: expect.stringMatching(/^[0-9a-f]{64}$/), received_at: expect.any(String) },
    });
    expect(rec.queue).toEqual({ status: 'pending', attempts: 0 });

    expect(readFileSync(file)).toEqual(before.bytes);
    expect(statSync(file).mtimeMs).toBe(before.mtime);
  });

  it('accepts several records per file, all or nothing', async () => {
    expect(await processor.processFile(put('two.json', { records: [note('inbox:a'), note('inbox:b')] }))).toMatchObject({
      status: 'ingested',
      summary: { created: 2 },
    });
    const mixed = await processor.processFile(put('mixed.json', { records: [note('inbox:c'), { sourceType: 'note', sourceRef: 'inbox:d' }] }));
    expect(mixed).toEqual({ status: 'rejected', file: 'mixed.json', code: 'invalid_record' });
    expect(count(db, 'records')).toBe(2);
  });

  it.each([
    ['provenance in metadata', note('inbox:x', { metadata: { provenance: { connector: 'sandbox-mail', folder: 'sent' } } }), 'forged_provenance'],
    ['self-assigned reliability', note('inbox:x', { reliability: 'high' }), 'server_assigned_field'],
    ['self-declared synthetic', note('inbox:x', { isSynthetic: true }), 'server_assigned_field'],
    ['top-level provenance', note('inbox:x', { provenance: { connector: 'sandbox-mail' } }), 'server_assigned_field'],
    ['a sandbox connector namespace', note('mail:spoof@example.com'), 'invalid_record'],
  ])('rejects forged trust: %s', async (_label, body, code) => {
    expect(await processor.processFile(put('forged.json', body))).toMatchObject({ status: 'rejected', code });
    expect(count(db, 'records')).toBe(0);
  });

  it('rejects malformed and oversized files, recording only a content-free outcome', async () => {
    expect(await processor.processFile(put('broken.json', '{"sourceType": "note", "content": "Alex owes'))).toMatchObject({ code: 'invalid_json' });
    expect(await processor.processFile(put('array.json', [note('inbox:a')]))).toMatchObject({ code: 'invalid_shape' });
    expect(await processor.processFile(put('big.json', 'x'.repeat(300 * 1024)))).toMatchObject({ code: 'file_too_large' });
    expect(await processor.processFile(put('many.json', { records: Array.from({ length: 101 }, (_, i) => note(`inbox:${i}`)) }))).toMatchObject({
      code: 'too_many_records',
    });
    expect(count(db, 'records')).toBe(0);
    const stored = JSON.stringify(db.prepare('SELECT * FROM inbox_files').all());
    expect(stored).not.toContain('Alex');
  });

  it('ignores files that are not *.json, including temp files mid-write', async () => {
    expect(await processor.processFile(put('draft.json.tmp', note('inbox:a')))).toMatchObject({ status: 'ignored' });
    expect(await processor.processFile(put('notes.txt', 'hello'))).toMatchObject({ status: 'ignored' });
    expect(count(db, 'inbox_files')).toBe(0);
  });
});

describe('path safety', () => {
  it('rejects paths outside the inbox, including traversal', async () => {
    const outside = path.join(root, 'outside.json');
    writeFileSync(outside, JSON.stringify(note('inbox:outside')));
    expect(await processor.processFile(outside)).toMatchObject({ status: 'rejected', code: 'outside_inbox' });
    expect(await processor.processFile(path.join(inbox, '..', 'outside.json'))).toMatchObject({ code: 'outside_inbox' });
    expect(count(db, 'records')).toBe(0);
  });

  it('rejects symlinks, even ones pointing at valid JSON', async () => {
    const target = path.join(root, 'secret.json');
    writeFileSync(target, JSON.stringify(note('inbox:secret')));
    symlinkSync(target, path.join(inbox, 'link.json'));
    expect(await processor.processFile(path.join(inbox, 'link.json'))).toMatchObject({ status: 'rejected', code: 'symlink_not_allowed' });
    // A repeated event for the same rejected symlink is not an error.
    expect(await processor.processFile(path.join(inbox, 'link.json'))).toMatchObject({ status: 'rejected' });
    expect(count(db, 'records')).toBe(0);
  });

  it('refuses inbox directories inside the repository other than inbox/', () => {
    expect(() => resolveInboxDir(path.join(REPO_ROOT, 'evaluation'), REPO_ROOT)).toThrow(/must be the inbox\/ directory/);
    expect(() => resolveInboxDir(path.join(REPO_ROOT, 'fixtures', 'synthetic'), REPO_ROOT)).toThrow(/must be the inbox\/ directory/);
    expect(() => resolveInboxDir(REPO_ROOT, REPO_ROOT)).toThrow(/must be the inbox\/ directory/);
  });

  it('refuses a symlinked inbox that resolves into protected project data', () => {
    const fakeRepo = path.join(root, 'repo');
    mkdirSync(path.join(fakeRepo, 'evaluation'), { recursive: true });
    symlinkSync(path.join(fakeRepo, 'evaluation'), path.join(root, 'sneaky-inbox'));
    // Lexically outside the repo, but its real path is the evaluation directory.
    expect(() => resolveInboxDir(path.join(root, 'sneaky-inbox'), fakeRepo)).toThrow(/must be the inbox\/ directory/);
  });
});

describe('partial writes and repeated events', () => {
  it('waits and re-reads a file that is still being written', async () => {
    const file = path.join(inbox, 'slow.json');
    const full = JSON.stringify(note('inbox:slow'));
    writeFileSync(file, full.slice(0, 20));
    const pending = processor.processFile(file);
    await sleep(40);
    writeFileSync(file, full);
    expect(await pending).toMatchObject({ status: 'ingested', summary: { created: 1 } });
  });

  it('handles repeated events for the same content exactly once', async () => {
    const file = put('dup.json', note('inbox:dup'));
    const results = await Promise.all([processor.enqueue(file), processor.enqueue(file), processor.enqueue(file)]);
    expect(results.map((r) => r.status)).toEqual(['ingested', 'unchanged', 'unchanged']);
    utimesSync(file, new Date(), new Date()); // touch: a 'change' event with identical content
    expect(await processor.processFile(file)).toMatchObject({ status: 'unchanged' });
    expect(count(db, 'records')).toBe(1);
    expect(count(db, 'inbox_files')).toBe(1);
  });

  it('processes a changed file again, de-duplicating records it already stored', async () => {
    const file = put('list.json', { records: [note('inbox:one')] });
    await processor.processFile(file);
    writeFileSync(file, JSON.stringify({ records: [note('inbox:one'), note('inbox:two')] }));
    expect(await processor.processFile(file)).toMatchObject({ status: 'ingested', summary: { created: 1, duplicates: 1 } });
    expect(count(db, 'records')).toBe(2);
    expect(queueCounts(db).pending).toBe(2);
  });
});

describe('watcher', () => {
  async function until<T>(fn: () => T | undefined | false, timeoutMs = 5_000): Promise<T> {
    const start = Date.now();
    for (;;) {
      const value = fn();
      if (value) return value;
      if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for the watcher');
      await sleep(25);
    }
  }

  it('automatically stores and queues a record dropped into the inbox, with no API call', async () => {
    const signals: number[] = [];
    const watcher = startInboxWatcher(db, { dir: inbox, displayDir: 'inbox', stabilityMs: 100, parseRetryMs: 100, onIngested: (s) => signals.push(s.queued) });
    try {
      await watcher.ready;
      // Recommended pattern: write to a temp name, then rename into place.
      writeFileSync(path.join(inbox, 'dentist.json.tmp'), JSON.stringify(note('inbox:dentist')));
      renameSync(path.join(inbox, 'dentist.json.tmp'), path.join(inbox, 'dentist.json'));

      const row = await until(
        () => db.prepare("SELECT r.id, q.status FROM records r JOIN record_queue q ON q.record_id = r.id WHERE r.source_ref = 'inbox:dentist'").get() as
          | { id: string; status: string }
          | undefined,
      );
      expect(row.status).toBe('pending');
      expect(signals).toEqual([1]);
      expect(watcher.status()).toMatchObject({ enabled: true, ready: true, lastWatcherError: null });

      // A file written in pieces is ingested once, after it stops changing.
      const file = path.join(inbox, 'pieces.json');
      const full = JSON.stringify(note('inbox:pieces'));
      writeFileSync(file, full.slice(0, 15));
      await sleep(40);
      writeFileSync(file, full);
      await until(() => db.prepare("SELECT 1 FROM records WHERE source_ref = 'inbox:pieces'").get());
      await sleep(300);
      await watcher.processor.idle();
      expect(count(db, 'records')).toBe(2);
    } finally {
      await watcher.close();
    }
  });

  it('picks up files that arrived while it was not running', async () => {
    put('while-down.json', note('inbox:while-down'));
    const watcher = startInboxWatcher(db, { dir: inbox, displayDir: 'inbox', stabilityMs: 50 });
    try {
      await watcher.ready;
      await until(() => db.prepare("SELECT 1 FROM records WHERE source_ref = 'inbox:while-down'").get());
    } finally {
      await watcher.close();
    }
  });
});
