import { z } from 'zod';
import { RECORD_SOURCE_TYPES } from '../agent/intention-states.ts';
import { parseInstant } from '../lib/time.ts';
import type { RecordInput, SourceAdapter, SourceAssertion } from '../services/records.ts';

/*
 * Records from untrusted callers: HTTP clients (POST /api/records) and files
 * dropped into the inbox. Nothing such a caller sends can make a record
 * trusted:
 * - reliability, isSynthetic and provenance are assigned by the server, and
 *   supplying them is rejected;
 * - `metadata` is kept as untrusted data and may not contain `provenance`;
 * - source references may not imitate the sandbox connectors' namespaces.
 */

const RESERVED_SOURCE_REF = /^(mail|mail-draft|notes|journal|calendar|chat):/i;
const SERVER_ASSIGNED_FIELDS = ['reliability', 'isSynthetic', 'provenance', 'sourceAdapter', 'source_adapter', 'id'] as const;
const MAX_METADATA_BYTES = 8 * 1024;

export const EXTERNAL_LIMITS = { maxContentChars: 20_000, maxRecordsPerRequest: 50, maxRecordsPerFile: 100 } as const;

export const externalRecordSchema = z
  .object({
    sourceType: z.enum(RECORD_SOURCE_TYPES),
    sourceRef: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .refine((v) => !RESERVED_SOURCE_REF.test(v), 'reserved source reference prefix'),
    content: z.string().min(1).max(EXTERNAL_LIMITS.maxContentChars),
    title: z.string().max(500).optional(),
    author: z.string().max(500).optional(),
    occurredAt: z.string().refine((v) => parseInstant(v) !== null, 'invalid timestamp').optional(),
    metadata: z
      .record(z.string(), z.unknown())
      .refine((m) => JSON.stringify(m).length <= MAX_METADATA_BYTES, 'metadata too large')
      .optional(),
  })
  .strict();
export type ExternalRecord = z.infer<typeof externalRecordSchema>;

export interface RecordRejection {
  index: number;
  code: 'server_assigned_field' | 'forged_provenance' | 'invalid_record';
  /** Field paths only, never values. */
  paths: string[];
}

export type ExternalBatch =
  | { ok: true; records: ExternalRecord[] }
  | { ok: false; code: 'invalid_shape' | 'too_many_records' | 'empty'; rejections: [] }
  | { ok: false; code: 'invalid_records'; rejections: RecordRejection[] };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function checkRecord(value: unknown, index: number): ExternalRecord | RecordRejection {
  if (isObject(value)) {
    const assigned = SERVER_ASSIGNED_FIELDS.filter((k) => k in value);
    if (assigned.length) return { index, code: 'server_assigned_field', paths: [...assigned] };
    if (isObject(value.metadata) && 'provenance' in value.metadata) {
      return { index, code: 'forged_provenance', paths: ['metadata.provenance'] };
    }
  }
  const result = externalRecordSchema.safeParse(value);
  if (result.success) return result.data;
  return { index, code: 'invalid_record', paths: [...new Set(result.error.issues.map((i) => i.path.join('.') || '(root)'))] };
}

/**
 * Accept one record object, or `{ "records": [...] }`. All-or-nothing: if any
 * record is rejected, none are returned.
 */
export function parseExternalBatch(body: unknown, maxRecords: number): ExternalBatch {
  let items: unknown[] | null = null;
  if (isObject(body) && 'records' in body) {
    items = Array.isArray(body.records) && Object.keys(body).length === 1 ? body.records : null;
  } else if (isObject(body)) {
    items = [body];
  }
  if (!items) return { ok: false, code: 'invalid_shape', rejections: [] };
  if (!items.length) return { ok: false, code: 'empty', rejections: [] };
  if (items.length > maxRecords) return { ok: false, code: 'too_many_records', rejections: [] };
  const checked = items.map(checkRecord);
  const rejections = checked.filter((c): c is RecordRejection => 'code' in c);
  if (rejections.length) return { ok: false, code: 'invalid_records', rejections };
  return { ok: true, records: checked as ExternalRecord[] };
}

/**
 * Turn an untrusted record into ingestion input. Trust fields are fixed here:
 * unknown reliability, not verified synthetic, and provenance that states only
 * what the adapter itself observed.
 */
export function toUntrustedIngest(
  record: ExternalRecord,
  adapter: Extract<SourceAdapter, 'inbox' | 'api'>,
  observed: Record<string, unknown>,
): { input: RecordInput; source: SourceAssertion } {
  return {
    input: { ...record, reliability: 'unknown', isSynthetic: false, metadata: record.metadata ?? {} },
    source: { adapter, provenance: { adapter, verification: 'none', ...observed } },
  };
}
