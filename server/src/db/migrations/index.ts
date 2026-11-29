import { readFileSync } from 'node:fs';

export interface Migration {
  version: number;
  name: string;
  sql: string;
  /** Table rebuilds need foreign keys off; the runner re-checks them before commit. */
  foreignKeysOff?: boolean;
}

const load = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');

/**
 * Ordered, append-only migrations. `version` is stored in SQLite's `user_version`.
 * Shipped migration files are FROZEN: never edit one; add a new file instead.
 */
export const migrations: readonly Migration[] = [
  { version: 1, name: 'initial', sql: load('./0001_initial.sql') },
  { version: 2, name: 'lifecycle_integrity', sql: load('./0002_lifecycle_integrity.sql'), foreignKeysOff: true },
  { version: 3, name: 'ingestion_queue', sql: load('./0003_ingestion_queue.sql') },
  { version: 4, name: 'agent_runs', sql: load('./0004_agent_runs.sql') },
  { version: 5, name: 'task_purpose', sql: load('./0005_task_purpose.sql') },
  { version: 6, name: 'execution_control', sql: load('./0006_execution_control.sql') },
];

export const LATEST_SCHEMA_VERSION = migrations.length;
