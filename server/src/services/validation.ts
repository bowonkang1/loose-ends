import { z } from 'zod';
import { PublicError } from '../lib/errors.ts';
import { parseInstant, toUtcIso } from '../lib/time.ts';

/** Parse service input; the error lists field paths only, never the offending values. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const paths = [...new Set(result.error.issues.map((i) => i.path.join('.') || '(root)'))];
    throw new PublicError(422, 'invalid_input', `Invalid input at: ${paths.join(', ')}`);
  }
  return result.data;
}

/** Strict ISO-8601 timestamp with an explicit offset, normalized to UTC. */
export const utcTimestamp = z
  .string()
  .refine((v) => parseInstant(v) !== null, 'invalid timestamp')
  .transform((v) => toUtcIso(v)!);
