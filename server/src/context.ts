import type { AgentRuntime } from './agent/runtime.ts';
import type { Db } from './db/connection.ts';
import { type AgentTrigger, createAgentTrigger } from './services/agent-trigger.ts';
import type { InboxStatus } from './sources/inbox.ts';
import { loadSyntheticDataset, type SyntheticDataset } from './sources/synthetic.ts';

/** Everything routes need, injected so tests can supply their own. */
export interface AppContext {
  db: Db;
  trigger: AgentTrigger;
  inbox: () => InboxStatus | null;
  demoDataset: () => SyntheticDataset;
  allowedOrigins: ReadonlySet<string>;
  allowedHostnames: readonly string[];
  /** The agent runtime, or null when the agent is not configured. */
  agent: () => AgentRuntime | null;
}

export const DEFAULT_CLIENT_ORIGINS = ['http://127.0.0.1:5173', 'http://localhost:5173'];

export function buildContext(deps: Pick<AppContext, 'db'> & Partial<Omit<AppContext, 'db'>> & { demoDatasetName?: string }): AppContext {
  let dataset: SyntheticDataset | null = null;
  return {
    db: deps.db,
    trigger: deps.trigger ?? createAgentTrigger(),
    inbox: deps.inbox ?? (() => null),
    demoDataset: deps.demoDataset ?? (() => (dataset ??= loadSyntheticDataset(deps.demoDatasetName ?? 'noa-lindqvist'))),
    allowedOrigins: deps.allowedOrigins ?? new Set(DEFAULT_CLIENT_ORIGINS),
    allowedHostnames: deps.allowedHostnames ?? [],
    agent: deps.agent ?? (() => null),
  };
}
