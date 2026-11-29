import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { logError } from '../lib/log.ts';

/*
 * Live agent events for monitoring (Phase 5). Events carry IDs, names,
 * statuses and counts only: never record content, excerpts or model text.
 */

export type AgentEvent =
  | { type: 'run_started'; runId: string; trigger: string; recordIds: string[]; providerMode: string; model: string; at: string }
  | { type: 'record_started'; runId: string; recordId: string; at: string }
  | { type: 'model_request'; runId: string; recordId: string; turn: number; inputTokens: number; outputTokens: number; toolCalls: number; at: string }
  | { type: 'tool_call'; runId: string; recordId: string; tool: string; status: 'succeeded' | 'failed' | 'denied'; code: string | null; durationMs: number; at: string }
  | { type: 'record_finished'; runId: string; recordId: string; status: 'processed' | 'failed' | 'released'; reason: string | null; at: string }
  | { type: 'run_finished'; runId: string; status: string; outcome: string; costUsd: number; inputTokens: number; outputTokens: number; at: string }
  | { type: 'agent_enabled_changed'; enabled: boolean; at: string }
  | { type: 'budget_exhausted'; scope: 'total'; totalBudgetUsd: number; at: string };

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;
export type AgentEventInput = DistributiveOmit<AgentEvent, 'at'>;

export interface AgentEvents {
  emit(event: AgentEventInput): void;
  subscribe(listener: (event: AgentEvent) => void): () => void;
  /** The most recent events (ring buffer). */
  recent(limit?: number): AgentEvent[];
}

export function createAgentEvents({ bufferSize = 500 } = {}): AgentEvents {
  const listeners = new Set<(event: AgentEvent) => void>();
  const buffer: AgentEvent[] = [];
  return {
    emit(input) {
      const event = { ...input, at: new Date().toISOString() } as AgentEvent;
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
