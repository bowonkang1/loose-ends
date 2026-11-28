import type { Db } from '../db/connection.ts';
import { PublicError } from '../lib/errors.ts';
import { type SyntheticDataset, toTrustedIngest } from '../sources/synthetic.ts';
import { ingestBatch, type IngestionSummary } from './ingestion.ts';

/*
 * Demo delivery: hands the next synthetic batch to the normal ingestion
 * pipeline. Progress is persisted, and the batch ingestion plus the progress
 * update commit together in an IMMEDIATE transaction with a compare-and-set,
 * so a batch is delivered exactly once even with concurrent requests or
 * several connections.
 */

export interface DemoProgress {
  dataset: string;
  delivered: number;
  total: number;
  nextBatch: string | null;
}

export type DemoDelivery =
  | { done: true; progress: DemoProgress }
  | { done: false; batch: string; deliveredAt: string; summary: IngestionSummary; progress: DemoProgress };

function nextIndex(db: Db, dataset: string): number {
  db.prepare('INSERT INTO demo_progress (dataset) VALUES (?) ON CONFLICT (dataset) DO NOTHING').run(dataset);
  return (db.prepare('SELECT next_batch_index AS n FROM demo_progress WHERE dataset = ?').get(dataset) as { n: number }).n;
}

export function demoProgress(db: Db, data: SyntheticDataset): DemoProgress {
  const row = db.prepare('SELECT next_batch_index AS n FROM demo_progress WHERE dataset = ?').get(data.manifest.dataset) as
    | { n: number }
    | undefined;
  const delivered = Math.min(row?.n ?? 0, data.batches.length);
  return { dataset: data.manifest.dataset, delivered, total: data.batches.length, nextBatch: data.batches[delivered]?.batch ?? null };
}

export function deliverNextBatch(db: Db, data: SyntheticDataset): DemoDelivery {
  const dataset = data.manifest.dataset;
  return db
    .transaction((): DemoDelivery => {
      const index = nextIndex(db, dataset);
      const batch = data.batches[index];
      if (!batch) return { done: true, progress: demoProgress(db, data) };

      const summary = ingestBatch(
        db,
        'synthetic',
        batch.records.map((r) => toTrustedIngest(r, { dataset, batch: batch.batch })),
      );
      const advanced = db
        .prepare(
          `UPDATE demo_progress SET next_batch_index = next_batch_index + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE dataset = ? AND next_batch_index = ?`,
        )
        .run(dataset, index).changes;
      if (advanced !== 1) throw new PublicError(409, 'demo_conflict', 'another request delivered this batch first');
      return { done: false, batch: batch.batch, deliveredAt: batch.deliveredAt, summary, progress: demoProgress(db, data) };
    })
    .immediate();
}
