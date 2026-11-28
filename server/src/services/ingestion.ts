import type { Db } from '../db/connection.ts';
import { ingestRecord, type RecordInput, type SourceAdapter, type SourceAssertion } from './records.ts';

/*
 * Shared ingestion pipeline for every source adapter (synthetic batches, the
 * inbox watcher, POST /api/records). A batch is stored and queued in one
 * transaction: either every record is stored and queued, or none is.
 */

export interface IngestionItem {
  input: RecordInput;
  source: SourceAssertion;
}

export interface IngestionItemResult {
  index: number;
  status: 'created' | 'duplicate';
  recordId: string;
  queued: boolean;
}

export interface IngestionSummary {
  adapter: SourceAdapter;
  received: number;
  created: number;
  duplicates: number;
  queued: number;
  items: IngestionItemResult[];
}

export function ingestBatch(db: Db, adapter: SourceAdapter, items: readonly IngestionItem[]): IngestionSummary {
  return db.transaction((): IngestionSummary => {
    const results = items.map((item, index): IngestionItemResult => {
      if (item.source.adapter !== adapter) throw new Error('ingestBatch: mixed adapters in one batch');
      const outcome = ingestRecord(db, item.input, item.source);
      return { index, status: outcome.created ? 'created' : 'duplicate', recordId: outcome.id, queued: outcome.queued };
    });
    return {
      adapter,
      received: results.length,
      created: results.filter((r) => r.status === 'created').length,
      duplicates: results.filter((r) => r.status === 'duplicate').length,
      queued: results.filter((r) => r.queued).length,
      items: results,
    };
  })();
}
