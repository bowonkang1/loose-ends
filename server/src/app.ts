import { randomUUID } from 'node:crypto';
import express from 'express';
import type { ErrorRequestHandler } from 'express';
import { buildContext } from './context.ts';
import { PublicError } from './lib/errors.ts';
import { hostGuard, mutationGuard } from './lib/http-guards.ts';
import { logError } from './lib/log.ts';
import { agentRouter } from './routes/agent.ts';
import { healthRouter } from './routes/health.ts';
import { ingestionRouter } from './routes/ingestion.ts';
import { intentionsRouter } from './routes/intentions.ts';
import { proposalsRouter } from './routes/proposals.ts';
import { recordsRouter } from './routes/records.ts';

export type AppDeps = Parameters<typeof buildContext>[0];

/** Build the Express app without binding a port, so tests can drive it directly. */
export function createApp(deps: AppDeps) {
  const ctx = buildContext(deps);
  const app = express();
  app.disable('x-powered-by');

  // Guards run before the body is parsed: Host allowlist for every API call,
  // origin/content-type checks for every mutation.
  app.use('/api', hostGuard(ctx.allowedHostnames), mutationGuard(ctx.allowedOrigins));
  app.use(express.json({ limit: '256kb' }));

  app.use('/api', healthRouter(ctx.db));
  app.use('/api', recordsRouter(ctx));
  app.use('/api', intentionsRouter(ctx));
  app.use('/api', ingestionRouter(ctx));
  app.use('/api', agentRouter(ctx));
  app.use('/api', proposalsRouter(ctx));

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
