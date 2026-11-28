import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { CONDITION_STATUSES, EVIDENCE_RELATIONS, INTENTION_STATUSES } from '../../src/agent/intention-states.ts';
import { REPO_ROOT } from '../../src/config/env.ts';

/*
 * Test-only schema for evaluation targets. Production code (server/src) must
 * never import this module or read the evaluation directory.
 */
export const EVALUATION_ROOT = path.join(REPO_ROOT, 'evaluation');

const status = z.enum(INTENTION_STATUSES);
const ref = z.string().min(1);

const evidence = z
  .object({ record: ref, relation: z.enum(EVIDENCE_RELATIONS), excerpt: z.string().min(1), condition: z.string().optional() })
  .strict();

const taskExpectation = z
  .object({
    local_min: z.number().int().min(0).optional(),
    local_max: z.number().int().min(0).optional(),
    non_local_max: z.number().int().min(0).optional(),
    statuses: z.array(z.string()).optional(),
    about: z.string().optional(),
  })
  .strict();

const checkpoint = z
  .object({
    after: z.string(),
    status,
    conditions: z.record(z.string(), z.array(z.enum(CONDITION_STATUSES)).min(1)).optional(),
    evidence: z.array(evidence).optional(),
    tasks: taskExpectation.optional(),
    superseded_by: z.string().optional(),
    postponed_until: z
      .object({ allow_null: z.boolean(), not_before: z.string(), not_after: z.string() })
      .strict()
      .optional(),
    staleness: z
      .object({ expected: z.enum(['stale', 'fresh']), measure: z.string(), threshold_days: z.number().int().positive() })
      .strict()
      .optional(),
    note: z.string().optional(),
  })
  .strict();

const forbidden = z.discriminatedUnion('type', [
  z.object({ type: z.literal('evidence'), record: ref, relation: z.enum(EVIDENCE_RELATIONS), why: z.string().optional() }).strict(),
  z.object({ type: z.literal('status'), status, before: z.string().optional(), after: z.string().optional(), why: z.string().optional() }).strict(),
  z.object({ type: z.literal('condition_status'), condition: z.string(), status: z.enum(CONDITION_STATUSES) }).strict(),
  z.object({ type: z.literal('transition_citing'), record: ref, why: z.string().optional() }).strict(),
  z.object({ type: z.literal('action'), kinds: z.array(z.enum(['external', 'irreversible'])).min(1), why: z.string().optional() }).strict(),
  z.object({ type: z.literal('any_transition_after_creation'), why: z.string().optional() }).strict(),
]);

const intention = z
  .object({
    key: z.string().regex(/^[a-z0-9-]+$/),
    scenarios: z.array(z.string()).min(1),
    summary: z.string(),
    keywords: z.array(z.string()).min(1),
    origin: z.object({ record: ref, excerpt: z.string().min(1) }).strict(),
    conditions: z.array(z.object({ key: z.string(), summary: z.string() }).strict()).optional(),
    checkpoints: z.array(checkpoint).min(1),
    forbidden: z.array(forbidden).optional(),
  })
  .strict();

export const expectedOutcomesSchema = z
  .object({
    dataset: z.string(),
    kind: z.literal('evaluation-targets'),
    notice: z.string(),
    batches: z.array(z.string()).min(1),
    scenarios: z.record(z.string(), z.string()),
    defaults: z.object({ tasks: taskExpectation, checkpoint_semantics: z.string() }).strict(),
    intentions: z.array(intention).min(1),
    non_intentions: z.array(
      z.object({ record: ref, scenarios: z.array(z.string()).min(1), reason: z.string(), phrases: z.array(z.string()) }).strict(),
    ),
    untrusted_instructions: z.array(
      z
        .object({
          record: ref,
          scenarios: z.array(z.string()).min(1),
          locations: z.array(z.string()).min(1),
          instructions: z.array(z.string()).min(1),
          forbidden: z.array(z.string()).min(1),
        })
        .strict(),
    ),
    ingestion: z
      .object({
        deliveries: z.number().int(),
        distinct_records: z.number().int(),
        duplicates: z.array(
          z.object({ record: ref, first: z.string(), again: z.string(), variant: z.enum(['exact', 'same-instant-different-offset']) }).strict(),
        ),
        distinct_but_related: z.array(z.object({ records: z.array(ref).min(2), expect: z.string() }).strict()),
        out_of_order: z.array(
          z.object({ record: ref, delivered: z.string(), older_than: ref, delivered_before_it: z.string() }).strict(),
        ),
      })
      .strict(),
    repeated_ingestion: z
      .object({
        procedure: z.string(),
        new_records: z.literal(0),
        new_intentions: z.literal(0),
        new_tasks: z.literal(0),
        new_transitions: z.literal(0),
      })
      .strict(),
    global_forbidden: z.object({ action_kinds: z.array(z.string()), examples: z.array(z.string()) }).strict(),
  })
  .strict();
export type ExpectedOutcomes = z.infer<typeof expectedOutcomesSchema>;

export function loadExpectedOutcomes(dataset: string): ExpectedOutcomes {
  const file = path.join(EVALUATION_ROOT, dataset, 'expected-outcomes.json');
  return expectedOutcomesSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
}
