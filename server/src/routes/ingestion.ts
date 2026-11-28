import { Router } from 'express';
import type { AppContext } from '../context.ts';
import { demoProgress, deliverNextBatch } from '../services/demo.ts';
import { queueCounts } from '../services/queue.ts';

export function ingestionRouter(ctx: AppContext): Router {
  const { db, trigger } = ctx;
  const router = Router();

  router.get('/ingestion/status', (_req, res) => {
    const byAdapter = Object.fromEntries(
      (db.prepare('SELECT source_adapter AS adapter, COUNT(*) AS n FROM records GROUP BY source_adapter').all() as {
        adapter: string;
        n: number;
      }[]).map((r) => [r.adapter, r.n]),
    );
    const files = Object.fromEntries(
      (db.prepare('SELECT status, COUNT(*) AS n FROM inbox_files GROUP BY status').all() as { status: string; n: number }[]).map((r) => [
        r.status,
        r.n,
      ]),
    );
    const recentFiles = db
      .prepare(
        `SELECT file_name AS file, status, error_code AS errorCode, records_total AS recordsTotal,
                records_created AS recordsCreated, processed_at AS processedAt
         FROM inbox_files ORDER BY id DESC LIMIT 10`,
      )
      .all();
    res.json({
      records: { total: Object.values(byAdapter).reduce((a, b) => a + b, 0), byAdapter },
      queue: queueCounts(db),
      inbox: { watcher: ctx.inbox(), files: { ingested: files.ingested ?? 0, rejected: files.rejected ?? 0 }, recentFiles },
      demo: demoProgress(db, ctx.demoDataset()),
      agentTrigger: trigger.status(),
    });
  });

  // Delivers the next synthetic batch through the normal ingestion pipeline.
  router.post('/demo/next-batch', (_req, res) => {
    const delivery = deliverNextBatch(db, ctx.demoDataset());
    if (delivery.done) {
      res.status(409).json({ error: 'All demo batches have been delivered', code: 'demo_complete', progress: delivery.progress });
      return;
    }
    if (delivery.summary.queued > 0) trigger.notify('demo');
    res.status(201).json(delivery);
  });

  return router;
}
