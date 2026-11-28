import { PublicError } from './errors.ts';

export interface SafeErrorSummary {
  name: string;
  code?: string;
  message?: string; // only for PublicError
  frames?: string[];
}

const SAFE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/**
 * Reduce an error to fields that cannot carry record content.
 * Messages are dropped (and so is the first line of `stack`, which repeats the
 * message) unless the error is a PublicError. Stack frames contain only
 * function names and file paths.
 */
export function summarizeError(err: unknown, { includeFrames = false } = {}): SafeErrorSummary {
  if (!(err instanceof Error)) return { name: 'NonError' };
  const summary: SafeErrorSummary = { name: /^[A-Za-z]\w{0,63}$/.test(err.name) ? err.name : 'Error' };
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' && SAFE_CODE.test(code)) summary.code = code;
  if (err instanceof PublicError) {
    summary.code = err.code;
    summary.message = err.message;
  }
  if (includeFrames && err.stack) {
    summary.frames = err.stack
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('at '))
      .slice(0, 10);
  }
  return summary;
}

export interface ErrorContext {
  errorId?: string;
  method?: string;
  route?: string;
}

export function logError(scope: string, err: unknown, context: ErrorContext = {}): void {
  const summary = summarizeError(err, { includeFrames: process.env.NODE_ENV !== 'production' });
  console.error(`[${scope}] error`, JSON.stringify({ ...context, ...summary }));
}
