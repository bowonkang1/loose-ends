import { randomUUID } from 'node:crypto';
import express from 'express';
import type { ErrorRequestHandler } from 'express';
import type { Db } from './db/connection.ts';
import { PublicError } from './lib/errors.ts';
import { logError } from './lib/log.ts';
import { healthRouter } from './routes/health.ts';

export interface AppDeps {
  db: Db;
}

/** Build the Express app without binding a port, so tests can drive it directly. */
export function createApp({ db }: AppDeps) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.use('/api', healthRouter(db));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(errorHandler);
  return app;
}

// body-parser errors (malformed JSON, oversized body); their messages can quote the body.
const BODY_ERRORS: Record<string, string> = {
  'entity.parse.failed': 'Invalid JSON body',
  'entity.too.large': 'Request body too large',
};

/**
 * Never echo or log error messages, which may contain record content. Only
 * PublicError messages (written by us, content-free) reach clients or logs.
 */
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const errorId = `err_${randomUUID()}`;
  const route = `${req.baseUrl}${req.route?.path ?? ''}` || '(unmatched)';

  if (err instanceof PublicError) {
    if (err.status >= 500) logError('server', err, { errorId, method: req.method, route });
    res.status(err.status).json({ error: err.message, code: err.code, errorId });
    return;
  }
  const bodyErrorType = typeof err?.type === 'string' ? err.type : undefined;
  if (bodyErrorType && typeof err.status === 'number' && err.status >= 400 && err.status < 500) {
    res.status(err.status).json({ error: BODY_ERRORS[bodyErrorType] ?? 'Bad request', errorId });
    return;
  }
  logError('server', err, { errorId, method: req.method, route });
  res.status(500).json({ error: 'Internal server error', errorId });
};
