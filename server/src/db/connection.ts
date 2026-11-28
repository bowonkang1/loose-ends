import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { LATEST_SCHEMA_VERSION, migrations } from './migrations/index.ts';

export type Db = Database.Database;

/** Open a SQLite database (file path or ':memory:') with project-wide pragmas. */
export function openDatabase(filename: string): Db {
  if (filename !== ':memory:') mkdirSync(path.dirname(filename), { recursive: true });
  const db = new Database(filename);
  db.pragma('foreign_keys = ON');
  // Wait for another connection's write lock instead of failing immediately.
  db.pragma('busy_timeout = 5000');
  if (filename !== ':memory:') db.pragma('journal_mode = WAL');
  return db;
}

export function getSchemaVersion(db: Db): number {
  return db.pragma('user_version', { simple: true }) as number;
}

/**
 * Apply pending migrations in order, each in its own transaction. Returns versions applied.
 * `targetVersion` exists so tests can build a database at an older schema.
 */
export function migrate(db: Db, targetVersion = LATEST_SCHEMA_VERSION): number[] {
  const current = getSchemaVersion(db);
  if (current > LATEST_SCHEMA_VERSION) {
    throw new Error(
      `Database schema v${current} is newer than this code supports (v${LATEST_SCHEMA_VERSION}).`,
    );
  }
  const applied: number[] = [];
  for (const m of migrations) {
    if (m.version <= current || m.version > targetVersion) continue;
    // PRAGMA foreign_keys is a no-op inside a transaction, so toggle it outside.
    if (m.foreignKeysOff) db.pragma('foreign_keys = OFF');
    try {
      db.transaction(() => {
        db.exec(m.sql);
        const violations = db.pragma('foreign_key_check') as unknown[];
        if (violations.length) {
          throw new Error(`Migration v${m.version} left ${violations.length} foreign key violation(s).`);
        }
        db.pragma(`user_version = ${m.version}`);
      })();
    } finally {
      if (m.foreignKeysOff) db.pragma('foreign_keys = ON');
    }
    applied.push(m.version);
  }
  return applied;
}
