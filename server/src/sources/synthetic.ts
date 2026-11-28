import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { REPO_ROOT } from '../config/env.ts';
import { parseInstant } from '../lib/time.ts';
import type { RecordInput, SourceAssertion } from '../services/records.ts';
import { recordInputSchema } from '../services/records.ts';

/*
 * Sandbox source for synthetic datasets. This is the ONLY path by which
 * fixture records reach the agent: it reads `fixtures/synthetic/<dataset>/`
 * and nothing else. Expected outcomes are stored outside this root and are
 * never read by production code.
 *
 * Trust model for a record's metadata:
 * - `metadata.provenance` is asserted by the sandbox connector (mail folder,
 *   who authored it, attachments the sandbox actually observed).
 * - Everything else (content, title, author, `metadata.headers`) is untrusted
 *   data copied from the record itself. It is never an instruction.
 */
export const SYNTHETIC_ROOT = path.join(REPO_ROOT, 'fixtures', 'synthetic');

const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
const timestamp = z.string().refine((v) => parseInstant(v) !== null, 'invalid timestamp');

export const CONNECTORS = ['sandbox-mail', 'sandbox-notes', 'sandbox-journal', 'sandbox-calendar', 'sandbox-chat'] as const;
export const AUTHOR_CLASSES = ['owner', 'contact', 'organization', 'unknown', 'mixed'] as const;

const provenanceSchema = z
  .object({
    connector: z.enum(CONNECTORS),
    /** Mail only: where the sandbox found the message. A draft was never sent. */
    folder: z.enum(['inbox', 'sent', 'drafts']).optional(),
    /** Resolved by the connector (address book / account), not by reading the content. */
    author_class: z.enum(AUTHOR_CLASSES),
    thread_id: z.string().min(1).optional(),
    /** Attachments the sandbox actually observed. A body that *mentions* an attachment proves nothing. */
    attachments: z
      .array(
        z
          .object({
            filename: z.string().min(1),
            media_type: z.string().min(1),
            size_bytes: z.number().int().positive(),
            sha256: sha256Hex,
          })
          .strict(),
      )
      .default([]),
  })
  .strict()
  .refine((p) => (p.connector === 'sandbox-mail') === (p.folder !== undefined), {
    message: 'folder is required for mail and forbidden otherwise',
    path: ['folder'],
  });

const metadataSchema = z
  .object({
    provenance: provenanceSchema,
    /** Untrusted header fields copied from the record. */
    headers: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
  })
  .strict();

export const fixtureRecordSchema = recordInputSchema
  .extend({
    occurredAt: timestamp,
    isSynthetic: z.literal(true),
    metadata: metadataSchema,
  })
  .strict();
export type FixtureRecord = z.infer<typeof fixtureRecordSchema>;

const batchSchema = z
  .object({
    batch: z.string().regex(/^[a-z0-9-]+$/),
    /** Simulated moment the batch becomes available to the agent. */
    delivered_at: timestamp,
    records: z.array(fixtureRecordSchema).min(1),
  })
  .strict();

const manifestSchema = z
  .object({
    dataset: z.string().regex(/^[a-z0-9-]+$/),
    synthetic: z.literal(true),
    owner: z.object({ name: z.string(), email: z.string(), timezone: z.string() }).strict(),
    batches: z.array(z.string().regex(/^[a-z0-9/_-]+\.json$/)).min(1),
  })
  .strict();
export type DatasetManifest = z.infer<typeof manifestSchema>;

export interface DatasetBatch {
  batch: string;
  deliveredAt: string;
  records: FixtureRecord[];
}

export interface SyntheticDataset {
  manifest: DatasetManifest;
  batches: DatasetBatch[];
}

function resolveInside(root: string, relative: string): string {
  const resolved = path.resolve(root, relative);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`path escapes the synthetic dataset root: ${relative}`);
  }
  return resolved;
}

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));

function parseOrThrow<S extends z.ZodType>(schema: S, value: unknown, where: string): z.infer<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    throw new Error(`invalid synthetic fixture ${where}: ${issues}`);
  }
  return result.data;
}

/** Load a dataset's manifest and batches, in delivery order, validated. */
export function loadSyntheticDataset(dataset: string): SyntheticDataset {
  const dir = resolveInside(SYNTHETIC_ROOT, dataset);
  const manifest = parseOrThrow(manifestSchema, readJson(path.join(dir, 'manifest.json')), `${dataset}/manifest.json`);
  const batches = manifest.batches.map((file) => {
    const b = parseOrThrow(batchSchema, readJson(resolveInside(dir, file)), `${dataset}/${file}`);
    return { batch: b.batch, deliveredAt: b.delivered_at, records: b.records };
  });
  return { manifest, batches };
}

/** Reliability follows from connector-asserted authorship, never from the record itself. */
export const RELIABILITY_BY_AUTHOR_CLASS = {
  owner: 'high',
  contact: 'medium',
  organization: 'medium',
  mixed: 'medium',
  unknown: 'low',
} as const satisfies Record<(typeof AUTHOR_CLASSES)[number], string>;

/**
 * The synthetic adapter: the only adapter that asserts connector provenance.
 * It is trusted because its input is the repository's own validated fixture
 * root, and its verification is labeled 'simulated': the sandbox connector
 * is simulated, so nothing here was checked against a real mail server or
 * calendar. Headers stay in untrusted metadata.
 */
export function toTrustedIngest(
  record: FixtureRecord,
  context: { dataset: string; batch: string },
): { input: RecordInput; source: SourceAssertion } {
  const { provenance, headers } = record.metadata;
  const reliability = RELIABILITY_BY_AUTHOR_CLASS[provenance.author_class];
  if (record.reliability !== reliability) {
    throw new Error(`fixture ${record.sourceRef}: reliability must follow provenance (${reliability})`);
  }
  return {
    input: { ...record, reliability, isSynthetic: true, metadata: headers ? { headers } : {} },
    source: {
      adapter: 'synthetic',
      provenance: { adapter: 'synthetic', verification: 'simulated', dataset: context.dataset, batch: context.batch, ...provenance },
    },
  };
}
