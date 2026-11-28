import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { watch, type FSWatcher } from 'chokidar';
import type { Db } from '../db/connection.ts';
import { logError } from '../lib/log.ts';
import { ingestBatch, type IngestionSummary } from '../services/ingestion.ts';
import { EXTERNAL_LIMITS, parseExternalBatch, toUntrustedIngest } from './external.ts';

/*
 * Inbox adapter: watches one dedicated directory (depth 0, symlinks not
 * followed) and ingests each new or changed `*.json` file through the shared
 * pipeline. Files are only read, never modified or deleted.
 *
 * File format: a single record object, or { "records": [ ... ] }, using the
 * untrusted external record schema (see external.ts). A file is all-or-nothing.
 *
 * To avoid half-written files, write to a temporary name (e.g. `x.json.tmp`,
 * ignored) and rename it to `x.json`. As a fallback, the watcher waits for the
 * file size to stabilize and retries a failed parse once.
 */

export const INBOX_LIMITS = { maxFileBytes: 256 * 1024, maxRecordsPerFile: EXTERNAL_LIMITS.maxRecordsPerFile } as const;

export type InboxFileOutcome =
  | { status: 'ingested'; file: string; summary: IngestionSummary }
  | { status: 'rejected'; file: string; code: string }
  | { status: 'unchanged' | 'ignored'; file: string };

/**
 * Resolve and create the inbox directory. Inside the repository, only
 * `<repo>/inbox` (or a directory below it) is allowed, so the watcher can never
 * be pointed at source code, fixtures, or any other project directory.
 */
export function resolveInboxDir(dir: string, repoRoot: string): string {
  const inside = (child: string, parent: string) => child === parent || child.startsWith(parent + path.sep);
  const check = (candidate: string, repo: string) => {
    if (inside(candidate, repo) && !inside(candidate, path.join(repo, 'inbox'))) {
      throw new Error('INBOX_DIR inside the repository must be the inbox/ directory');
    }
  };
  check(path.resolve(dir), path.resolve(repoRoot)); // before creating anything
  mkdirSync(dir, { recursive: true });
  const real = realpathSync(dir);
  check(real, realpathSync(repoRoot)); // again after resolving symlinks
  return real;
}

const RECORD_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json$/;

export class InboxProcessor {
  private chain: Promise<unknown> = Promise.resolve();
  private readonly db: Db;
  private readonly inboxDir: string;
  private readonly parseRetryMs: number;
  private readonly onIngested: (summary: IngestionSummary) => void;

  constructor(db: Db, inboxDir: string, opts: { parseRetryMs?: number; onIngested?: (summary: IngestionSummary) => void } = {}) {
    this.db = db;
    this.inboxDir = inboxDir;
    this.parseRetryMs = opts.parseRetryMs ?? 500;
    this.onIngested = opts.onIngested ?? (() => {});
  }

  /** Queue a path for processing; events are handled one at a time, in order. */
  enqueue(filePath: string): Promise<InboxFileOutcome> {
    const next = this.chain.then(() => this.processFile(filePath));
    this.chain = next.catch(() => {});
    return next;
  }

  /** Resolves when all queued events have been handled. */
  idle(): Promise<void> {
    return this.chain.then(() => {});
  }

  async processFile(filePath: string): Promise<InboxFileOutcome> {
    const file = path.basename(filePath);
    if (!file.endsWith('.json')) return { status: 'ignored', file };

    let bytes: Buffer | null = null;
    for (let attempt = 0; ; attempt++) {
      const read = this.readSafely(filePath);
      if ('ignored' in read) return { status: 'ignored', file };
      if ('code' in read) return this.reject(file, read.code, read.sha256 ?? null, read.size ?? 0);
      bytes = read.bytes;
      try {
        JSON.parse(bytes.toString('utf8'));
        break;
      } catch {
        // Possibly still being written: wait once and read again.
        if (attempt >= 1) break;
        await sleep(this.parseRetryMs);
      }
    }

    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (this.db.prepare('SELECT 1 FROM inbox_files WHERE file_name = ? AND sha256 = ?').get(file, sha256)) {
      return { status: 'unchanged', file };
    }

    let body: unknown;
    try {
      body = JSON.parse(bytes.toString('utf8'));
    } catch {
      return this.reject(file, 'invalid_json', sha256, bytes.length);
    }
    const batch = parseExternalBatch(body, INBOX_LIMITS.maxRecordsPerFile);
    if (!batch.ok) {
      const code = batch.code === 'invalid_records' ? (batch.rejections[0]?.code ?? 'invalid_record') : batch.code;
      return this.reject(file, code, sha256, bytes.length);
    }

    const receivedAt = new Date().toISOString();
    const summary = this.db.transaction(() => {
      const s = ingestBatch(
        this.db,
        'inbox',
        batch.records.map((r) => toUntrustedIngest(r, 'inbox', { file, file_sha256: sha256, received_at: receivedAt })),
      );
      this.db
        .prepare(
          `INSERT INTO inbox_files (file_name, sha256, size_bytes, status, records_total, records_created)
           VALUES (?, ?, ?, 'ingested', ?, ?)`,
        )
        .run(file, sha256, bytes.length, s.received, s.created);
      return s;
    })();
    if (summary.queued > 0) this.onIngested(summary);
    return { status: 'ingested', file, summary };
  }

  private readSafely(
    filePath: string,
  ): { bytes: Buffer } | { ignored: true } | { code: string; sha256?: string; size?: number } {
    let stat;
    try {
      stat = lstatSync(filePath);
    } catch {
      return { ignored: true }; // vanished between event and read
    }
    if (stat.isSymbolicLink()) return { code: 'symlink_not_allowed' };
    if (!stat.isFile()) return { code: 'not_a_regular_file' };
    if (!RECORD_NAME.test(path.basename(filePath))) return { code: 'invalid_file_name' };
    let real: string;
    try {
      real = realpathSync(filePath);
    } catch {
      return { ignored: true };
    }
    if (path.dirname(real) !== this.inboxDir) return { code: 'outside_inbox' };
    if (stat.size > INBOX_LIMITS.maxFileBytes) return { code: 'file_too_large', size: stat.size };

    // O_NOFOLLOW: refuse if the path was swapped for a symlink after the checks above.
    let fd: number;
    try {
      fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch {
      return { code: 'unreadable' };
    }
    try {
      const size = fstatSync(fd).size;
      if (size > INBOX_LIMITS.maxFileBytes) return { code: 'file_too_large', size };
      const bytes = Buffer.alloc(size);
      let offset = 0;
      while (offset < size) {
        const n = readSync(fd, bytes, offset, size - offset, offset);
        if (n === 0) break;
        offset += n;
      }
      return { bytes: bytes.subarray(0, offset) };
    } finally {
      closeSync(fd);
    }
  }

  private reject(file: string, code: string, sha256: string | null, size: number): InboxFileOutcome {
    // Remembered per (file name, content hash) so repeated events stay quiet; no content is stored.
    // Files rejected before they could be read (e.g. symlinks) use an all-zero hash.
    this.db
      .prepare(
        `INSERT INTO inbox_files (file_name, sha256, size_bytes, status, error_code)
         VALUES (?, ?, ?, 'rejected', ?) ON CONFLICT (file_name, sha256) DO NOTHING`,
      )
      .run(file, sha256 ?? '0'.repeat(64), size, code);
    return { status: 'rejected', file, code };
  }
}

export interface InboxStatus {
  enabled: boolean;
  ready: boolean;
  directory: string;
  lastWatcherError: string | null;
}

export interface InboxWatcher {
  processor: InboxProcessor;
  status(): InboxStatus;
  /** Resolves once the initial scan is complete. */
  ready: Promise<void>;
  close(): Promise<void>;
}

export function startInboxWatcher(
  db: Db,
  opts: { dir: string; displayDir: string; stabilityMs?: number; parseRetryMs?: number; onIngested?: (s: IngestionSummary) => void },
): InboxWatcher {
  const processor = new InboxProcessor(db, opts.dir, { parseRetryMs: opts.parseRetryMs, onIngested: opts.onIngested });
  const state = { ready: false, lastWatcherError: null as string | null };
  const watcher: FSWatcher = watch(opts.dir, {
    depth: 0,
    followSymlinks: false,
    ignoreInitial: false, // files added while the server was down are picked up (and de-duplicated)
    persistent: true,
    awaitWriteFinish: { stabilityThreshold: opts.stabilityMs ?? 300, pollInterval: 50 },
    ignored: (p, stats) => p !== opts.dir && (stats?.isDirectory() === true || (stats?.isFile() === true && !p.endsWith('.json'))),
  });
  const handle = (p: string) => {
    processor.enqueue(p).catch((err: unknown) => logError('inbox', err));
  };
  watcher.on('add', handle).on('change', handle);
  watcher.on('error', (err: unknown) => {
    const code = (err as { code?: unknown } | null)?.code;
    state.lastWatcherError = typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code) ? code : 'watcher_error';
    logError('inbox', err);
  });
  const ready = new Promise<void>((resolve) => {
    watcher.once('ready', () => {
      state.ready = true;
      resolve();
    });
  });
  return {
    processor,
    ready,
    status: () => ({ enabled: true, ready: state.ready, directory: opts.displayDir, lastWatcherError: state.lastWatcherError }),
    async close() {
      await watcher.close();
      await processor.idle();
    },
  };
}
