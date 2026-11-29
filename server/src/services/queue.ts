import { randomUUID } from 'node:crypto';
import type { Db } from '../db/connection.ts';
import { PublicError } from '../lib/errors.ts';

/*
 * SQLite-backed processing queue: one entry per stored record.
 *
 *   pending ──claim──▶ processing ──complete──▶ processed
 *      ▲                  │  │
 *      └──release/fail────┘  └──fail (attempts exhausted) / lease expired──▶ failed
 *
 * Only `completeClaim` (called by the agent after it has actually handled the
 * records) marks entries processed. Claims run in IMMEDIATE transactions, so
 * two connections can never claim the same entry.
 */

export const QUEUE_LIMITS = {
  maxClaim: 25,
  maxInFlight: 50,
  maxAttempts: 3,
  defaultLeaseMs: 5 * 60_000,
  maxLeaseMs: 30 * 60_000,
} as const;

export const QUEUE_STATUSES = ['pending', 'processing', 'processed', 'failed'] as const;
export type QueueStatus = (typeof QUEUE_STATUSES)[number];

const ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/;
type Clock = { now?: number };
const iso = (ms: number) => new Date(ms).toISOString();
const nowMs = (c: Clock) => c.now ?? Date.now();

/** Add a stored record to the queue. Returns false if it was already queued. */
export function enqueueRecord(db: Db, recordId: string): boolean {
  return db.prepare('INSERT INTO record_queue (record_id) VALUES (?) ON CONFLICT (record_id) DO NOTHING').run(recordId).changes === 1;
}

export function queueCounts(db: Db): Record<QueueStatus, number> {
  const counts = Object.fromEntries(QUEUE_STATUSES.map((s) => [s, 0])) as Record<QueueStatus, number>;
  for (const row of db.prepare('SELECT status, COUNT(*) AS n FROM record_queue GROUP BY status').all() as { status: QueueStatus; n: number }[]) {
    counts[row.status] = row.n;
  }
  return counts;
}

export interface QueueEntry {
  seq: number;
  recordId: string;
  status: QueueStatus;
  attempts: number;
  enqueuedAt: string;
}

/** Oldest pending entries, without claiming them. */
export function listPending(db: Db, limit: number = QUEUE_LIMITS.maxClaim): QueueEntry[] {
  return db
    .prepare(
      `SELECT seq, record_id AS recordId, status, attempts, enqueued_at AS enqueuedAt
       FROM record_queue WHERE status = 'pending' ORDER BY seq LIMIT ?`,
    )
    .all(Math.min(Math.max(1, limit), QUEUE_LIMITS.maxClaim)) as QueueEntry[];
}

/**
 * Return expired claims to pending, or mark them failed once attempts are
 * exhausted. With `all: true` every in-flight claim is treated as abandoned;
 * use that only at startup, when no worker from a previous process survives.
 */
export function recoverExpired(db: Db, opts: Clock & { all?: boolean } = {}): { requeued: number; failed: number } {
  const now = iso(nowMs(opts));
  const expired = opts.all ? `status = 'processing'` : `status = 'processing' AND lease_expires_at <= @now`;
  return db.transaction(() => {
    const failed = db
      .prepare(
        `UPDATE record_queue SET status = 'failed', claim_id = NULL, claimed_by = NULL, lease_expires_at = NULL,
           last_error = 'lease_expired_max_attempts', updated_at = @now
         WHERE ${expired} AND attempts >= @max`,
      )
      .run({ now, max: QUEUE_LIMITS.maxAttempts }).changes;
    const requeued = db
      .prepare(
        `UPDATE record_queue SET status = 'pending', claim_id = NULL, claimed_by = NULL, lease_expires_at = NULL,
           last_error = 'lease_expired', updated_at = @now
         WHERE ${expired}`,
      )
      .run({ now }).changes;
    return { requeued, failed };
  })();
}

export interface Claim {
  claimId: string;
  workerId: string;
  leaseExpiresAt: string;
  entries: QueueEntry[];
}

/** Atomically claim up to `limit` pending entries, oldest first. */
export function claimRecords(db: Db, opts: Clock & { workerId: string; limit?: number; leaseMs?: number }): Claim {
  if (!/^[A-Za-z0-9._:-]{1,64}$/.test(opts.workerId)) throw new PublicError(422, 'invalid_worker_id', 'workerId must be 1-64 safe characters');
  const limit = Math.min(Math.max(1, Math.trunc(opts.limit ?? QUEUE_LIMITS.maxClaim)), QUEUE_LIMITS.maxClaim);
  const leaseMs = Math.min(Math.max(1_000, opts.leaseMs ?? QUEUE_LIMITS.defaultLeaseMs), QUEUE_LIMITS.maxLeaseMs);
  const now = nowMs(opts);
  const claimId = `clm_${randomUUID()}`;
  const leaseExpiresAt = iso(now + leaseMs);

  const run = db.transaction((): Claim => {
    recoverExpired(db, { now });
    const inFlight = (db.prepare("SELECT COUNT(*) AS n FROM record_queue WHERE status = 'processing'").get() as { n: number }).n;
    const take = Math.min(limit, Math.max(0, QUEUE_LIMITS.maxInFlight - inFlight));
    if (take > 0) {
      db.prepare(
        `UPDATE record_queue
         SET status = 'processing', attempts = attempts + 1, claim_id = @claimId, claimed_by = @workerId,
             lease_expires_at = @lease, updated_at = @now
         WHERE seq IN (SELECT seq FROM record_queue WHERE status = 'pending' ORDER BY seq LIMIT @take)`,
      ).run({ claimId, workerId: opts.workerId, lease: leaseExpiresAt, now: iso(now), take });
    }
    const entries = db
      .prepare(
        `SELECT seq, record_id AS recordId, status, attempts, enqueued_at AS enqueuedAt
         FROM record_queue WHERE claim_id = ? ORDER BY seq`,
      )
      .all(claimId) as QueueEntry[];
    return { claimId, workerId: opts.workerId, leaseExpiresAt, entries };
  });
  return run.immediate();
}

function claimedIds(db: Db, claimId: string): Set<string> {
  return new Set(
    (db.prepare("SELECT record_id FROM record_queue WHERE claim_id = ? AND status = 'processing'").all(claimId) as { record_id: string }[]).map(
      (r) => r.record_id,
    ),
  );
}

function assertHeld(held: Set<string>, recordIds: readonly string[], claimId: string): void {
  if (!held.size) throw new PublicError(409, 'stale_claim', `claim ${claimId} holds no entries (expired, released or unknown)`);
  const missing = recordIds.filter((id) => !held.has(id));
  if (missing.length) throw new PublicError(409, 'stale_claim', `claim ${claimId} does not hold ${missing.length} of the given records`);
}

/**
 * Mark claimed entries processed. Call this only after the agent has actually
 * handled the records. Defaults to every entry the claim still holds.
 */
export function completeClaim(
  db: Db,
  opts: Clock & { claimId: string; recordIds?: readonly string[]; agentRunId?: string },
): { processed: number } {
  return db
    .transaction(() => {
      const held = claimedIds(db, opts.claimId);
      const ids = opts.recordIds ?? [...held];
      assertHeld(held, ids, opts.claimId);
      const stmt = db.prepare(
        `UPDATE record_queue
         SET status = 'processed', processed_at = @now, updated_at = @now, agent_run_id = @run,
             claim_id = NULL, claimed_by = NULL, lease_expires_at = NULL, last_error = NULL
         WHERE claim_id = @claimId AND record_id = @recordId`,
      );
      let processed = 0;
      for (const recordId of ids) {
        processed += stmt.run({ now: iso(nowMs(opts)), run: opts.agentRunId ?? null, claimId: opts.claimId, recordId }).changes;
      }
      return { processed };
    })
    .immediate();
}

/** Report a failure for one claimed record: retried until attempts run out, then failed. */
export function failClaimedRecord(
  db: Db,
  opts: Clock & { claimId: string; recordId: string; errorCode: string },
): { status: 'pending' | 'failed' } {
  if (!ERROR_CODE.test(opts.errorCode)) throw new PublicError(422, 'invalid_error_code', 'errorCode must be a short snake_case code');
  return db
    .transaction(() => {
      assertHeld(claimedIds(db, opts.claimId), [opts.recordId], opts.claimId);
      const { attempts } = db.prepare('SELECT attempts FROM record_queue WHERE record_id = ?').get(opts.recordId) as { attempts: number };
      const status: 'pending' | 'failed' = attempts >= QUEUE_LIMITS.maxAttempts ? 'failed' : 'pending';
      db.prepare(
        `UPDATE record_queue SET status = ?, last_error = ?, updated_at = ?,
           claim_id = NULL, claimed_by = NULL, lease_expires_at = NULL
         WHERE record_id = ?`,
      ).run(status, opts.errorCode, iso(nowMs(opts)), opts.recordId);
      return { status };
    })
    .immediate();
}

/** Give back everything a claim still holds, without spending an attempt. */
export function releaseClaim(db: Db, opts: Clock & { claimId: string }): { released: number } {
  return db
    .transaction(() => ({
      released: db
        .prepare(
          `UPDATE record_queue SET status = 'pending', attempts = MAX(attempts - 1, 0), updated_at = ?,
             claim_id = NULL, claimed_by = NULL, lease_expires_at = NULL
           WHERE claim_id = ? AND status = 'processing'`,
        )
        .run(iso(nowMs(opts)), opts.claimId).changes,
    }))
    .immediate();
}

/** Does `claimId` still hold `recordId` with an unexpired lease? Checked before every agent write. */
export function holdsClaim(db: Db, opts: Clock & { claimId: string; recordId: string }): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM record_queue
         WHERE claim_id = ? AND record_id = ? AND status = 'processing' AND lease_expires_at > ?`,
      )
      .get(opts.claimId, opts.recordId, iso(nowMs(opts))),
  );
}

/** Extend the lease of everything a claim still holds, if the lease has not already expired. */
export function renewClaim(db: Db, opts: Clock & { claimId: string; leaseMs?: number }): { renewed: number; leaseExpiresAt: string } {
  const now = nowMs(opts);
  const leaseMs = Math.min(Math.max(1_000, opts.leaseMs ?? QUEUE_LIMITS.defaultLeaseMs), QUEUE_LIMITS.maxLeaseMs);
  const leaseExpiresAt = iso(now + leaseMs);
  const renewed = db
    .prepare(
      `UPDATE record_queue SET lease_expires_at = ?, updated_at = ?
       WHERE claim_id = ? AND status = 'processing' AND lease_expires_at > ?`,
    )
    .run(leaseExpiresAt, iso(now), opts.claimId, iso(now)).changes;
  return { renewed, leaseExpiresAt };
}
