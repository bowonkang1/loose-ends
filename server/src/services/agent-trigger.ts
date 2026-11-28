import { logError } from '../lib/log.ts';

/**
 * Wakes the agent when records are queued. Signals are debounced and
 * coalesced: at most one run is in flight, and signals that arrive during a
 * run schedule exactly one follow-up run. The runner should drain the queue
 * (claim → process → complete) until nothing is pending.
 *
 * No runner is registered until Phase 4; until then signals are only counted.
 */
export type AgentRunner = (reason: string) => Promise<void>;

export interface AgentTriggerStatus {
  runnerRegistered: boolean;
  running: boolean;
  signals: number;
  runs: number;
  lastRunError: string | null;
}

export interface AgentTrigger {
  setRunner(runner: AgentRunner | null): void;
  notify(reason: string): void;
  status(): AgentTriggerStatus;
  /** Wait for an in-flight run (if any), then stop scheduling new ones. */
  close(): Promise<void>;
}

export function createAgentTrigger({ debounceMs = 250 } = {}): AgentTrigger {
  let runner: AgentRunner | null = null;
  let timer: NodeJS.Timeout | null = null;
  let current: Promise<void> | null = null;
  let rerun = false;
  let closed = false;
  let lastReason = 'startup';
  const stats = { signals: 0, runs: 0, lastRunError: null as string | null };

  const schedule = () => {
    if (closed || !runner || timer) return;
    timer = setTimeout(start, debounceMs);
  };

  function start() {
    timer = null;
    if (closed || !runner) return;
    if (current) {
      rerun = true;
      return;
    }
    const run = runner;
    stats.runs++;
    current = run(lastReason)
      .then(() => {
        stats.lastRunError = null;
      })
      .catch((err: unknown) => {
        stats.lastRunError = err instanceof Error ? err.name : 'NonError';
        logError('agent-trigger', err);
      })
      .finally(() => {
        current = null;
        if (rerun) {
          rerun = false;
          schedule();
        }
      });
  }

  return {
    setRunner(next) {
      runner = next;
      if (runner && stats.signals > 0) schedule();
    },
    notify(reason) {
      stats.signals++;
      lastReason = reason;
      if (current) rerun = true;
      else schedule();
    },
    status: () => ({ runnerRegistered: runner !== null, running: current !== null, ...stats }),
    async close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      await current;
    },
  };
}
