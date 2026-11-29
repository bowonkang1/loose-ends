import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/connection.ts';
import { logError } from '../lib/log.ts';

/*
 * Live agent events for monitoring and the audit trail. Events are emitted
 * where the runtime actually does the work; nothing here is synthesized.
 * They carry IDs, names, statuses, counts, durations and usage only: never
 * record content, excerpts, titles or model text.
 *
 * With a database, every event is appended to agent_audit_events first and
 * gets its `seq` (strictly increasing), which is the SSE event id used for
 * ordering and for replay after a reconnect.
 */

type Usage = { modelRequests: number; toolCalls: number; inputTokens: number; outputTokens: number; costUsd: number };
export type ControlMode = 'active' | 'paused' | 'stopped';

export type AgentEvent = { at: string; seq?: number } & (
  | { type: 'run_started'; runId: string; trigger: string; recordIds: string[]; providerMode: string; model: string }
  | { type: 'records_claimed'; runId: string; claimId: string; recordIds: string[] }
  | { type: 'record_started'; runId: string; recordId: string }
  | { type: 'context_retrieved'; runId: string; recordId: string; candidateIds: string[]; considered: number; chars: number }
  | { type: 'model_request_started'; runId: string; recordId: string; turn: number; estimatedInputTokens: number }
  | {
      type: 'model_request';
      runId: string;
      recordId: string;
      turn: number;
      inputTokens: number;
      outputTokens: number;
      toolCalls: number;
      durationMs?: number;
      finishReason?: string;
    }
  | { type: 'model_request_failed'; runId: string; recordId: string; turn: number; code: string; durationMs: number }
  | {
      type: 'tool_call';
      runId: string;
      recordId: string;
      tool: string;
      status: 'succeeded' | 'failed' | 'denied';
      code: string | null;
      durationMs: number;
      kind?: 'read' | 'write' | null;
      /** Content-free decision summary for writes: ids, statuses and relations only. */
      decision?: Record<string, unknown>;
    }
  | { type: 'intention_created'; runId: string; recordId: string; intentionId: string; status: string }
  | { type: 'intention_updated'; runId: string; recordId: string; intentionId: string; status: string; transitionId: string | null }
  | { type: 'evidence_linked'; runId: string; recordId: string; intentionId: string; evidenceIds: string[] }
  | { type: 'task_created'; runId: string; recordId: string; intentionId: string; taskId: string }
  | { type: 'proposal_created'; runId: string; recordId: string; intentionId: string; proposalId: string; toStatus: string }
  | { type: 'coverage_reviewed'; runId: string; recordId: string; status: string; items: number; issues: number; reviewRequests: number }
  | { type: 'budget_updated'; runId: string; used: Usage; remainingRunUsd: number; remainingTotalUsd: number | null }
  | { type: 'record_finished'; runId: string; recordId: string; status: 'processed' | 'failed' | 'released'; reason: string | null }
  | {
      type: 'run_finished';
      runId: string;
      status: string;
      outcome: string;
      stopReason?: string | null;
      costUsd: number;
      inputTokens: number;
      outputTokens: number;
      durationMs?: number;
      counts?: { processed: number; failed: number; released: number };
    }
  | { type: 'continuation_scheduled'; previousRunId: string; reason: string; pending: number }
  | { type: 'processing_blocked'; reason: string; runId?: string }
  | { type: 'control_changed'; mode: ControlMode; previousMode: ControlMode; reason: string | null; actor: 'user' | 'system' }
  | { type: 'agent_enabled_changed'; enabled: boolean }
  | { type: 'budget_exhausted'; scope: 'total'; totalBudgetUsd: number; remainingUsd?: number }
  | { type: 'proposal_decided'; proposalId: string; intentionId: string; decision: 'applied' | 'rejected' | 'stale'; actor: 'user'; transitionId: string | null }
);

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;
export type AgentEventInput = DistributiveOmit<AgentEvent, 'at' | 'seq'>;

export interface AgentEvents {
  emit(event: AgentEventInput): void;
  subscribe(listener: (event: AgentEvent) => void): () => void;
  /** The most recent events (ring buffer). */
  recent(limit?: number): AgentEvent[];
  /** Events after `seq` in order (from the audit table when persisted, else the buffer). */
  since(seq: number, limit?: number): AgentEvent[];
  listenerCount(): number;
}

export function createAgentEvents({ bufferSize = 500, db }: { bufferSize?: number; db?: Db } = {}): AgentEvents {
  const listeners = new Set<(event: AgentEvent) => void>();
  const buffer: AgentEvent[] = [];
  const insert = db?.prepare('INSERT INTO agent_audit_events (at, type, run_id, record_id, payload_json) VALUES (?, ?, ?, ?, ?)');
  let localSeq = 0;
  return {
    emit(input) {
      const event = { ...input, at: new Date().toISOString() } as AgentEvent;
      try {
        const { type, ...rest } = event as AgentEvent & Record<string, unknown>;
        event.seq = insert
          ? Number(insert.run(event.at, type, (rest.runId as string) ?? null, (rest.recordId as string) ?? null, JSON.stringify(rest)).lastInsertRowid)
          : ++localSeq;
      } catch (err) {
        // Auditing must not break the run; the event is still delivered live.
        logError('agent-audit', err);
      }
      buffer.push(event);
      if (buffer.length > bufferSize) buffer.shift();
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (err) {
          logError('agent-events', err);
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    recent: (limit = 100) => buffer.slice(-limit),
    since: (seq, limit = 500) => (db ? auditEvents(db, { since: seq, limit }) : buffer.filter((e) => (e.seq ?? 0) > seq).slice(0, limit)),
    listenerCount: () => listeners.size,
  };
}

/** Append each run's events as JSONL under the (git-ignored) private trace directory. */
export function writeTraceFiles(events: AgentEvents, dir: string): () => void {
  mkdirSync(dir, { recursive: true });
  return events.subscribe((event) => {
    if (!('runId' in event)) return;
    appendFileSync(path.join(dir, `${event.runId}.jsonl`), `${JSON.stringify(event)}\n`);
  });
}

/** Read the persisted audit trail in order (optionally one run). Content-free by construction. */
export function auditEvents(db: Db, opts: { since?: number; runId?: string; limit?: number } = {}): AgentEvent[] {
  const where = ['seq > ?'];
  const args: (string | number)[] = [opts.since ?? 0];
  if (opts.runId) {
    where.push('run_id = ?');
    args.push(opts.runId);
  }
  return (db
    .prepare(`SELECT seq, at, type, payload_json FROM agent_audit_events WHERE ${where.join(' AND ')} ORDER BY seq LIMIT ?`)
    .all(...args, opts.limit ?? 500) as { seq: number; at: string; type: string; payload_json: string }[]).map(
    (r) => ({ ...JSON.parse(r.payload_json), type: r.type, at: r.at, seq: r.seq }) as AgentEvent,
  );
}
