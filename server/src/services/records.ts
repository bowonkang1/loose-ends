import { createHash } from 'node:crypto';
import { z } from 'zod';
import { RECORD_SOURCE_TYPES, SOURCE_RELIABILITIES } from '../agent/intention-states.ts';
import type { Db } from '../db/connection.ts';
import { newId } from '../db/ids.ts';
import { parseInstant, toUtcIso } from '../lib/time.ts';
import { parseInput } from './validation.ts';

export const recordInputSchema = z.object({
  sourceType: z.enum(RECORD_SOURCE_TYPES),
  sourceRef: z.string().trim().min(1).max(1000),
  content: z.string().min(1),
  title: z.string().max(500).optional(),
  author: z.string().max(500).optional(),
  // Offset required; impossible dates (e.g. Feb 30) rejected rather than rolled over.
  occurredAt: z.string().refine((v) => parseInstant(v) !== null, 'invalid timestamp').optional(),
  reliability: z.enum(SOURCE_RELIABILITIES).default('unknown'),
  isSynthetic: z.boolean().default(false),
  metadata: z.record(z.string(), z.unknown()).default({}),
});
export type RecordInput = z.input<typeof recordInputSchema>;

export function contentHash(content: string): string {
  return createHash('sha256').update(content.replace(/\r\n?/g, '\n')).digest('hex');
}

/**
 * Store an original source record. Records are immutable once stored.
 * Identity is (source_type, source_ref, occurred_at, content_hash): re-ingesting
 * the same record is idempotent, but identical content from a different source,
 * locator, or time is kept as a distinct record. `occurred_at` is stored in UTC,
 * so one instant written with different offsets has one identity; a non-UTC
 * original is kept in metadata as `occurred_at_original`.
 */
export function ingestRecord(db: Db, raw: RecordInput): { id: string; created: boolean } {
  const input = parseInput(recordInputSchema, raw);
  const hash = contentHash(input.content);
  const occurredAt = toUtcIso(input.occurredAt);
  const metadata =
    input.occurredAt && !input.occurredAt.endsWith('Z')
      ? { ...input.metadata, occurred_at_original: input.occurredAt }
      : input.metadata;
  const id = newId('record');

  const { changes } = db
    .prepare(
      `INSERT INTO records (id, source_type, source_ref, title, content, author, occurred_at, content_hash, reliability, is_synthetic, metadata_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
    )
    .run(
      id,
      input.sourceType,
      input.sourceRef,
      input.title ?? null,
      input.content,
      input.author ?? null,
      occurredAt,
      hash,
      input.reliability,
      input.isSynthetic ? 1 : 0,
      JSON.stringify(metadata),
    );
  if (changes === 1) return { id, created: true };

  const existing = db
    .prepare(
      `SELECT id FROM records
       WHERE source_type = ? AND source_ref = ? AND COALESCE(occurred_at, '') = COALESCE(?, '') AND content_hash = ?`,
    )
    .get(input.sourceType, input.sourceRef, occurredAt, hash) as { id: string };
  return { id: existing.id, created: false };
}
