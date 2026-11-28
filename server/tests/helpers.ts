import { type Db, migrate, openDatabase } from '../src/db/connection.ts';
import { ingestRecord, type RecordInput } from '../src/services/records.ts';

export function freshDb(): Db {
  const db = openDatabase(':memory:');
  migrate(db);
  return db;
}

let refCounter = 0;
/** Ingest a synthetic record with sensible defaults; returns its id. */
export function addRecord(db: Db, content: string, overrides: Partial<RecordInput> = {}): string {
  return ingestRecord(db, {
    sourceType: 'email',
    sourceRef: `fixture:${++refCounter}`,
    content,
    isSynthetic: true,
    ...overrides,
  }).id;
}

export const count = (db: Db, table: string): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

export const statusOf = (db: Db, intentionId: string): string =>
  (db.prepare('SELECT status FROM intentions WHERE id = ?').get(intentionId) as { status: string }).status;
