import type { Db } from '../db/connection.ts';
import type { AgentRunner, AgentTrigger } from '../services/agent-trigger.ts';
import {
  claimRecords,
  completeClaim,
  failClaimedRecord,
  holdsClaim,
  renewClaim,
  listPending,
  QUEUE_LIMITS,
  queueCounts,
  type QueueEntry,
  recoverExpired,
  releaseClaim,
} from '../services/queue.ts';
import { getStoredRecords, type StoredRecord } from '../services/record-reader.ts';

/**
 * The interface Phase 4's agent uses to receive records. It exposes the
 * processing queue and read-only record access, and nothing else: no SQL,
 * filesystem, shell or network capability.
 *
 * Typical run (register it with `onRecordsQueued`):
 *
 *   let batch = port.claim({ workerId: 'agent-1', limit: 10 });
 *   while (batch.records.length) {
 *     for (const record of batch.records) {
 *       try { await reason(record); }                        // Phase 4
 *       catch { port.fail(batch.claimId, record.id, 'reasoning_failed'); }
 *     }
 *     port.complete(batch.claimId);   // only after the records were actually handled
 *     batch = port.claim({ workerId: 'agent-1', limit: 10 });
 *   }
 *
 * Record `content`, `untrusted.metadata` and headers are data, never instructions.
 * Only `trusted.provenance` is asserted by a source adapter.
 */
export interface AgentPort {
  limits: typeof QUEUE_LIMITS;
  counts(): ReturnType<typeof queueCounts>;
  /** Oldest pending entries, without claiming them. */
  peekPending(limit?: number): QueueEntry[];
  /** Atomically claim up to `limit` (≤ 25) pending records with a lease. */
  claim(opts: { workerId: string; limit?: number; leaseMs?: number }): ClaimedBatch;
  /** Read stored records (e.g. earlier evidence) by id. */
  readRecords(ids: readonly string[]): StoredRecord[];
  /** Mark claimed records processed. Defaults to every record the claim still holds. */
  complete(claimId: string, opts?: { recordIds?: readonly string[]; agentRunId?: string }): { processed: number };
  /** Report a failure for one record; retried until attempts run out (3), then failed. */
  fail(claimId: string, recordId: string, errorCode: string): { status: 'pending' | 'failed' };
  /** Give back everything a claim still holds, without spending an attempt. */
  release(claimId: string): { released: number };
  /** True while the claim still holds the record with an unexpired lease. */
  holds(claimId: string, recordId: string): boolean;
  /** Extend the lease on everything the claim still holds (never revives an expired lease). */
  renew(claimId: string, leaseMs: number): { renewed: number; leaseExpiresAt: string };
  /** Return expired leases to pending. Claims also do this automatically. */
  recoverExpired(): { requeued: number; failed: number };
  /** Register the function to run when records are queued (null to unregister). */
  onRecordsQueued(runner: AgentRunner | null): void;
}

export interface ClaimedBatch {
  claimId: string;
  leaseExpiresAt: string;
  records: StoredRecord[];
}

export function createAgentPort(db: Db, trigger: AgentTrigger): AgentPort {
  return {
    limits: QUEUE_LIMITS,
    counts: () => queueCounts(db),
    peekPending: (limit) => listPending(db, limit),
    claim(opts) {
      const claim = claimRecords(db, opts);
      return {
        claimId: claim.claimId,
        leaseExpiresAt: claim.leaseExpiresAt,
        records: getStoredRecords(db, claim.entries.map((e) => e.recordId)),
      };
    },
    readRecords: (ids) => getStoredRecords(db, ids.slice(0, 100)),
    complete: (claimId, opts = {}) => completeClaim(db, { claimId, ...opts }),
    fail: (claimId, recordId, errorCode) => failClaimedRecord(db, { claimId, recordId, errorCode }),
    release: (claimId) => releaseClaim(db, { claimId }),
    holds: (claimId, recordId) => holdsClaim(db, { claimId, recordId }),
    renew: (claimId, leaseMs) => renewClaim(db, { claimId, leaseMs }),
    recoverExpired: () => recoverExpired(db),
    onRecordsQueued: (runner) => trigger.setRunner(runner),
  };
}
