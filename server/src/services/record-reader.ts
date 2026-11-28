import type { SourceReliability } from '../agent/intention-states.ts';
import type { Db } from '../db/connection.ts';
import type { QueueStatus } from './queue.ts';

/**
 * A stored record as the API and the agent see it. Trusted and untrusted data
 * are kept in separate fields: `trusted` comes from the source adapter;
 * `untrusted` and `content` come from the record and are never instructions.
 */
export interface StoredRecord {
  id: string;
  sourceType: string;
  sourceRef: string;
  title: string | null;
  author: string | null;
  content: string;
  /** When the record was written/sent (UTC), as stated by the record. */
  occurredAt: string | null;
  /** When Loose Ends stored it. */
  ingestedAt: string;
  contentHash: string;
  reliability: SourceReliability;
  isSynthetic: boolean;
  trusted: { adapter: string; provenance: Record<string, unknown> | null };
  untrusted: { metadata: Record<string, unknown> };
  queue: { status: QueueStatus; attempts: number } | null;
}

export type RecordSummary = Omit<StoredRecord, 'content' | 'untrusted' | 'contentHash'>;

interface Row {
  id: string;
  source_type: string;
  source_ref: string;
  title: string | null;
  author: string | null;
  content: string;
  occurred_at: string | null;
  ingested_at: string;
  content_hash: string;
  reliability: SourceReliability;
  is_synthetic: number;
  source_adapter: string;
  provenance_json: string | null;
  metadata_json: string;
  queue_status: QueueStatus | null;
  queue_attempts: number | null;
}

const SELECT = `
  SELECT r.id, r.source_type, r.source_ref, r.title, r.author, r.content, r.occurred_at, r.ingested_at,
         r.content_hash, r.reliability, r.is_synthetic, r.source_adapter, r.provenance_json, r.metadata_json,
         q.status AS queue_status, q.attempts AS queue_attempts
  FROM records r LEFT JOIN record_queue q ON q.record_id = r.id`;

function toStored(row: Row): StoredRecord {
  return {
    id: row.id,
    sourceType: row.source_type,
    sourceRef: row.source_ref,
    title: row.title,
    author: row.author,
    content: row.content,
    occurredAt: row.occurred_at,
    ingestedAt: row.ingested_at,
    contentHash: row.content_hash,
    reliability: row.reliability,
    isSynthetic: row.is_synthetic === 1,
    trusted: { adapter: row.source_adapter, provenance: row.provenance_json ? JSON.parse(row.provenance_json) : null },
    untrusted: { metadata: JSON.parse(row.metadata_json) },
    queue: row.queue_status ? { status: row.queue_status, attempts: row.queue_attempts ?? 0 } : null,
  };
}

export function getStoredRecord(db: Db, id: string): StoredRecord | null {
  const row = db.prepare(`${SELECT} WHERE r.id = ?`).get(id) as Row | undefined;
  return row ? toStored(row) : null;
}

/** Records in the given order; unknown ids are skipped. */
export function getStoredRecords(db: Db, ids: readonly string[]): StoredRecord[] {
  const stmt = db.prepare(`${SELECT} WHERE r.id = ?`);
  return ids.flatMap((id) => {
    const row = stmt.get(id) as Row | undefined;
    return row ? [toStored(row)] : [];
  });
}

export function listRecordSummaries(
  db: Db,
  q: { limit: number; offset: number; adapter?: string; sourceType?: string; queueStatus?: QueueStatus },
): { items: RecordSummary[]; total: number } {
  const where: string[] = [];
  const params: Record<string, unknown> = { limit: q.limit, offset: q.offset };
  const filters = { adapter: 'r.source_adapter', sourceType: 'r.source_type', queueStatus: 'q.status' } as const;
  for (const [key, column] of Object.entries(filters) as [keyof typeof filters, string][]) {
    if (q[key]) {
      where.push(`${column} = @${key}`);
      params[key] = q[key];
    }
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = db.prepare(`${SELECT} ${clause} ORDER BY r.rowid DESC LIMIT @limit OFFSET @offset`).all(params) as Row[];
  const { n } = db
    .prepare(`SELECT COUNT(*) AS n FROM records r LEFT JOIN record_queue q ON q.record_id = r.id ${clause}`)
    .get(params) as { n: number };
  return {
    total: n,
    items: rows.map((row) => {
      const { content: _c, untrusted: _u, contentHash: _h, ...summary } = toStored(row);
      return summary;
    }),
  };
}
