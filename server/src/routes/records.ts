import { Router } from 'express';
import { z } from 'zod';
import { RECORD_SOURCE_TYPES } from '../agent/intention-states.ts';
import { PublicError } from '../lib/errors.ts';
import type { AppContext } from '../context.ts';
import { ingestBatch } from '../services/ingestion.ts';
import { QUEUE_STATUSES } from '../services/queue.ts';
import { getStoredRecord, listRecordSummaries } from '../services/record-reader.ts';
import { parseInput } from '../services/validation.ts';
import { EXTERNAL_LIMITS, parseExternalBatch, toUntrustedIngest } from '../sources/external.ts';
import { pageQuery } from './pagination.ts';

const listQuery = pageQuery.extend({
  adapter: z.enum(['legacy', 'internal', 'synthetic', 'inbox', 'api']).optional(),
  sourceType: z.enum(RECORD_SOURCE_TYPES).optional(),
  queueStatus: z.enum(QUEUE_STATUSES).optional(),
});

export function recordsRouter({ db, trigger }: AppContext): Router {
  const router = Router();

  router.get('/records', (req, res) => {
    const q = parseInput(listQuery, req.query);
    res.json({ ...listRecordSummaries(db, q), limit: q.limit, offset: q.offset });
  });

  router.get('/records/:id', (req, res) => {
    const record = getStoredRecord(db, req.params.id);
    if (!record) throw new PublicError(404, 'record_not_found', 'Record not found');
    res.json(record);
  });

  // Untrusted input: stored with adapter 'api', unknown reliability, no connector provenance.
  router.post('/records', (req, res) => {
    const batch = parseExternalBatch(req.body, EXTERNAL_LIMITS.maxRecordsPerRequest);
    if (!batch.ok) {
      res.status(422).json({ error: 'Invalid records', code: batch.code, rejections: batch.rejections });
      return;
    }
    const receivedAt = new Date().toISOString();
    const summary = ingestBatch(
      db,
      'api',
      batch.records.map((r) => toUntrustedIngest(r, 'api', { received_at: receivedAt })),
    );
    if (summary.queued > 0) trigger.notify('api');
    res.status(summary.created > 0 ? 201 : 200).json(summary);
  });

  return router;
}
