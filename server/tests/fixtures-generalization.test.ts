import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RELATION_TARGETS } from '../src/agent/lifecycle.ts';
import type { Db } from '../src/db/connection.ts';
import { toUtcIso } from '../src/lib/time.ts';
import { excerptOccursIn } from '../src/services/intentions.ts';
import { ingestBatch } from '../src/services/ingestion.ts';
import { findSensitiveContent } from '../src/safety/content-scan.ts';
import { loadSyntheticDataset, RELIABILITY_BY_AUTHOR_CLASS, SYNTHETIC_ROOT, toTrustedIngest } from '../src/sources/synthetic.ts';
import { count, freshDb } from './helpers.ts';
import { loadExpectedOutcomes } from './support/expected-outcomes.ts';

// The small extra sets: Phase 4.6 generalization (theo-albrecht) and Phase 4.7 held-out (marisol-vega).
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(path.join(dir, n)).isDirectory() ? files(path.join(dir, n)) : [path.join(dir, n)]));

describe.each(['theo-albrecht', 'marisol-vega', 'aiko-tanaka', 'devika-rao', 'gabriel-mendes'])('dataset %s', (DATASET) => {
  const data = loadSyntheticDataset(DATASET);
  const expected = loadExpectedOutcomes(DATASET);
  const all = data.batches.flatMap((b, i) => b.records.map((r) => ({ ...r, batch: b.batch, batchIndex: i })));
  const byRef = new Map(all.map((r) => [r.sourceRef, r]));
  const record = (ref: string) => byRef.get(ref) ?? (() => { throw new Error(`missing ${ref}`); })();

  it('loads, is synthetic, and follows the reliability policy', () => {
    expect(data.batches.map((b) => b.batch)).toEqual(expected.batches);
    expect(all).toHaveLength(expected.ingestion.deliveries);
    expect(byRef.size).toBe(all.length);
    for (const r of all) {
      expect(r.isSynthetic).toBe(true);
      expect(r.reliability, r.sourceRef).toBe(RELIABILITY_BY_AUTHOR_CLASS[r.metadata.provenance.author_class]);
      expect(Date.parse(toUtcIso(r.occurredAt)!)).toBeLessThanOrEqual(Date.parse(toUtcIso(data.batches[r.batchIndex]!.deliveredAt)!));
    }
  });

  it('references real records and verbatim excerpts consistent with the lifecycle rules', () => {
    for (const i of expected.intentions) {
      expect(excerptOccursIn(i.origin.excerpt, record(i.origin.record).content), i.key).toBe(true);
      for (const c of i.checkpoints) {
        for (const e of c.evidence ?? []) {
          expect(excerptOccursIn(e.excerpt, record(e.record).content), `${i.key} ${e.record}`).toBe(true);
          expect(RELATION_TARGETS[e.relation]).toContain(c.status);
          expect(record(e.record).batchIndex).toBeLessThanOrEqual(data.batches.findIndex((b) => b.batch === c.after));
        }
      }
      for (const f of i.forbidden ?? []) if ('record' in f) record(f.record);
    }
    for (const n of expected.non_intentions) record(n.record);
    for (const o of expected.ingestion.out_of_order) {
      expect(record(o.record).batchIndex).toBeGreaterThan(record(o.older_than).batchIndex);
      expect(Date.parse(toUtcIso(record(o.record).occurredAt)!)).toBeLessThan(Date.parse(toUtcIso(record(o.older_than).occurredAt)!));
    }
  });

  it('keeps answers out of agent-visible files and contains nothing sensitive', () => {
    const text = files(path.join(SYNTHETIC_ROOT, DATASET)).map((f) => readFileSync(f, 'utf8')).join('\n');
    for (const id of Object.keys(expected.scenarios)) expect(text).not.toMatch(new RegExp(`\\b${id}\\b`));
    expect(text).not.toMatch(/\b(expected|scenario|evaluation|label)\b/i);
    for (const i of expected.intentions) expect(text).not.toContain(i.key);
    expect(findSensitiveContent(text)).toEqual([]);
  });

  describe('ingestion', () => {
    let db: Db;
    beforeEach(() => {
      db = freshDb();
    });
    afterEach(() => db.close());

    it('ingests through the trusted synthetic adapter', () => {
      for (const b of data.batches) ingestBatch(db, 'synthetic', b.records.map((r) => toTrustedIngest(r, { dataset: DATASET, batch: b.batch })));
      expect(count(db, 'records')).toBe(expected.ingestion.distinct_records);
    });
  });
});

describe('prompt / benchmark separation', () => {
  it('the system prompt quotes no phrase from any synthetic fixture (besides structural vocabulary)', async () => {
    const { SYSTEM_PROMPT } = await import('../src/agent/prompt.ts');
    const content = files(SYNTHETIC_ROOT)
      .filter((f) => f.endsWith('.json'))
      .flatMap((f) => (JSON.parse(readFileSync(f, 'utf8')).records ?? []) as { content: string }[])
      .map((r) => r.content.toLowerCase())
      .join('\n');
    const structural = new Set(['sent', 'drafts', 'attached', 'maybe', 'someday', "i'm going to…", 'i need to…', "i'll…"]);
    const quoted = [...SYSTEM_PROMPT.matchAll(/"([^"]{4,})"/g)].map((m) => m[1]!.toLowerCase());
    expect(quoted.length).toBeGreaterThan(10);
    expect(quoted.filter((q) => !structural.has(q) && content.includes(q.replace(/…/g, '')))).toEqual([]);
  });
});
