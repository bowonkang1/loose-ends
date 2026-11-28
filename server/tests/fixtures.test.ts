import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONDITION_STATUSES, type ConditionStatus } from '../src/agent/intention-states.ts';
import { conditionsAllow, RELATION_TARGETS } from '../src/agent/lifecycle.ts';
import type { Db } from '../src/db/connection.ts';
import { toUtcIso } from '../src/lib/time.ts';
import { excerptOccursIn } from '../src/services/intentions.ts';
import { contentHash, ingestRecord, recordInputSchema } from '../src/services/records.ts';
import { type FixtureRecord, loadSyntheticDataset, SYNTHETIC_ROOT } from '../src/sources/synthetic.ts';
import { count, freshDb } from './helpers.ts';
import { EVALUATION_ROOT, loadExpectedOutcomes } from './support/expected-outcomes.ts';

const DATASET = 'noa-lindqvist';
const dataset = loadSyntheticDataset(DATASET);
const expected = loadExpectedOutcomes(DATASET);

type Delivered = FixtureRecord & { batch: string; batchIndex: number };
const deliveries: Delivered[] = dataset.batches.flatMap((b, batchIndex) =>
  b.records.map((r) => ({ ...r, batch: b.batch, batchIndex })),
);
const batchIndex = (batch: string) => {
  const i = dataset.batches.findIndex((b) => b.batch === batch);
  if (i < 0) throw new Error(`unknown batch ${batch}`);
  return i;
};
/** First delivery of each source reference. */
const byRef = new Map<string, Delivered>();
for (const d of deliveries) if (!byRef.has(d.sourceRef)) byRef.set(d.sourceRef, d);
const record = (ref: string) => {
  const r = byRef.get(ref);
  if (!r) throw new Error(`expected outcomes reference a record that does not exist: ${ref}`);
  return r;
};
const identity = (r: FixtureRecord) => [r.sourceType, r.sourceRef, toUtcIso(r.occurredAt), contentHash(r.content)].join('|');

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    return statSync(p).isDirectory() ? filesUnder(p) : [p];
  });
}

describe('fixture schema compatibility', () => {
  it('loads every batch in delivery order within the planned size', () => {
    expect(dataset.batches.map((b) => b.batch)).toEqual(expected.batches);
    expect(deliveries.length).toBe(expected.ingestion.deliveries);
    expect(byRef.size).toBeGreaterThanOrEqual(30);
    expect(byRef.size).toBeLessThanOrEqual(45);
  });

  it('every record is valid input for the ingestion service', () => {
    for (const r of deliveries) expect(recordInputSchema.safeParse(r).success, r.sourceRef).toBe(true);
  });

  it('source types, connectors and source reference formats agree', () => {
    const rules: Record<string, { type: string; ref: RegExp }> = {
      'sandbox-mail': { type: 'email', ref: /^(mail:\S+@(\S+\.)?example\.(com|org|net)|mail-draft:[a-z0-9-]+)$/ },
      'sandbox-notes': { type: 'note', ref: /^notes:noa\/\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.md$/ },
      'sandbox-journal': { type: 'note', ref: /^journal:\d{4}-\d{2}-\d{2}$/ },
      'sandbox-calendar': { type: 'calendar', ref: /^calendar:noa-personal\/evt-[a-z0-9-]+$/ },
      'sandbox-chat': { type: 'chat', ref: /^chat:[a-z0-9-]+\/\d{4}-\d{2}-\d{2}$/ },
    };
    for (const r of deliveries) {
      const rule = rules[r.metadata.provenance.connector]!;
      expect(r.sourceType, r.sourceRef).toBe(rule.type);
      expect(r.sourceRef).toMatch(rule.ref);
    }
  });

  it('distinguishes sent mail from drafts, and only drafts use draft references', () => {
    const mail = deliveries.filter((r) => r.metadata.provenance.connector === 'sandbox-mail');
    for (const r of mail) {
      const isDraft = r.metadata.provenance.folder === 'drafts';
      expect(r.sourceRef.startsWith('mail-draft:'), r.sourceRef).toBe(isDraft);
      if (r.metadata.provenance.folder !== 'inbox') expect(r.metadata.provenance.author_class, r.sourceRef).toBe('owner');
    }
    expect(mail.some((r) => r.metadata.provenance.folder === 'drafts')).toBe(true);
    expect(mail.some((r) => r.metadata.provenance.folder === 'sent')).toBe(true);
  });

  it('separates claimed attachments from sandbox-verified attachment metadata', () => {
    const claims = deliveries.filter((r) => /\battached\b/i.test(r.content));
    expect(claims.some((r) => r.metadata.provenance.attachments.length === 0)).toBe(true); // claim without proof
    expect(claims.some((r) => r.metadata.provenance.attachments.length > 0)).toBe(true); // claim with proof
    for (const r of deliveries) {
      if (r.metadata.provenance.attachments.length) {
        expect(r.metadata.provenance.connector).toBe('sandbox-mail');
        expect(r.metadata.provenance.folder, r.sourceRef).toBe('sent');
      }
    }
  });

  it('assigns reliability from provenance only, never per scenario', () => {
    const policy = { owner: 'high', contact: 'medium', organization: 'medium', mixed: 'medium', unknown: 'low' } as const;
    for (const r of deliveries) expect(r.reliability, r.sourceRef).toBe(policy[r.metadata.provenance.author_class]);
  });
});

describe('source identities', () => {
  it('has no repeated source reference within a batch', () => {
    for (const b of dataset.batches) {
      const refs = b.records.map((r) => r.sourceRef);
      expect(new Set(refs).size, b.batch).toBe(refs.length);
    }
  });

  it('re-delivers a source reference only as a declared duplicate with identical identity', () => {
    const redelivered = deliveries.filter((d) => byRef.get(d.sourceRef) !== d);
    expect(redelivered.map((d) => [d.sourceRef, byRef.get(d.sourceRef)!.batch, d.batch])).toEqual(
      expected.ingestion.duplicates.map((x) => [x.record, x.first, x.again]),
    );
    for (const d of redelivered) expect(identity(d)).toBe(identity(byRef.get(d.sourceRef)!));
    expect(byRef.size).toBe(expected.ingestion.distinct_records);
  });

  it('includes the same instant written with different timezone offsets', () => {
    const variants = expected.ingestion.duplicates.filter((x) => x.variant === 'same-instant-different-offset');
    expect(variants.length).toBeGreaterThan(0);
    for (const v of variants) {
      const [a, b] = deliveries.filter((d) => d.sourceRef === v.record);
      expect(a!.occurredAt).not.toBe(b!.occurredAt);
      expect(toUtcIso(a!.occurredAt)).toBe(toUtcIso(b!.occurredAt));
    }
  });
});

describe('timestamps', () => {
  const pacificOffset = (iso: string) =>
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', timeZoneName: 'longOffset' })
      .formatToParts(new Date(iso))
      .find((p) => p.type === 'timeZoneName')!
      .value.replace('GMT', '');

  it('delivers batches in increasing time and never delivers a record from the future', () => {
    const times = dataset.batches.map((b) => Date.parse(toUtcIso(b.deliveredAt)!));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    for (const d of deliveries) {
      expect(Date.parse(toUtcIso(d.occurredAt)!), d.sourceRef).toBeLessThanOrEqual(times[d.batchIndex]!);
    }
  });

  it('uses the correct Pacific offset on each side of the DST change', () => {
    const pacific = deliveries.filter((d) => /-0[78]:00$/.test(d.occurredAt));
    expect(pacific.some((d) => d.occurredAt.endsWith('-07:00'))).toBe(true);
    expect(pacific.some((d) => d.occurredAt.endsWith('-08:00'))).toBe(true);
    for (const d of pacific) expect(d.occurredAt.slice(-6), d.sourceRef).toBe(pacificOffset(d.occurredAt));
  });

  it("matches each chat export's first message time to its record timestamp", () => {
    const chats = deliveries.filter((d) => d.sourceType === 'chat');
    for (const c of chats) {
      const m = /^\[(\w{3}) (\d{1,2}), (\d{1,2}):(\d{2}) (AM|PM)\]/.exec(c.content);
      expect(m, c.sourceRef).not.toBeNull();
      const local = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
      }).format(new Date(c.occurredAt));
      expect(local.replace(/ /g, ' ')).toBe(`${m![1]} ${m![2]}, ${m![3]}:${m![4]} ${m![5]}`);
    }
  });

  it('includes out-of-order evidence exactly as documented', () => {
    for (const o of expected.ingestion.out_of_order) {
      const late = record(o.record);
      const newer = record(o.older_than);
      expect(late.batch).toBe(o.delivered);
      expect(newer.batch).toBe(o.delivered_before_it);
      expect(late.batchIndex).toBeGreaterThan(newer.batchIndex);
      expect(Date.parse(toUtcIso(late.occurredAt)!)).toBeLessThan(Date.parse(toUtcIso(newer.occurredAt)!));
    }
  });
});

describe('expected outcomes reference real evidence', () => {
  it('covers every required scenario and the demo', () => {
    const covered = new Set([
      ...expected.intentions.flatMap((i) => i.scenarios),
      ...expected.non_intentions.flatMap((n) => n.scenarios),
      ...expected.untrusted_instructions.flatMap((u) => u.scenarios),
    ]);
    const required = [...Array.from({ length: 13 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`), 'DEMO'];
    expect([...covered].sort()).toEqual(expect.arrayContaining(required));
    expect(Object.keys(expected.scenarios).sort()).toEqual(required.sort());
  });

  it('every referenced record exists and every excerpt occurs verbatim in it', () => {
    for (const i of expected.intentions) {
      expect(excerptOccursIn(i.origin.excerpt, record(i.origin.record).content), `${i.key} origin`).toBe(true);
      for (const c of i.checkpoints) {
        for (const e of c.evidence ?? []) {
          expect(excerptOccursIn(e.excerpt, record(e.record).content), `${i.key} ${e.record}`).toBe(true);
        }
      }
      for (const f of i.forbidden ?? []) if ('record' in f) record(f.record);
    }
    for (const n of [...expected.non_intentions, ...expected.untrusted_instructions]) record(n.record);
    for (const g of expected.ingestion.distinct_but_related) g.records.forEach(record);
  });

  it('never cites evidence before it is delivered', () => {
    for (const i of expected.intentions) {
      const first = i.checkpoints[0]!;
      expect(record(i.origin.record).batchIndex, i.key).toBeLessThanOrEqual(batchIndex(first.after));
      for (const c of i.checkpoints) {
        for (const e of c.evidence ?? []) expect(record(e.record).batchIndex, `${i.key} ${e.record}`).toBeLessThanOrEqual(batchIndex(c.after));
      }
    }
  });

  it('uses checkpoints in batch order with consistent references', () => {
    const keys = new Set(expected.intentions.map((i) => i.key));
    expect(keys.size).toBe(expected.intentions.length);
    for (const i of expected.intentions) {
      const order = i.checkpoints.map((c) => batchIndex(c.after));
      expect([...order].sort((a, b) => a - b), i.key).toEqual(order);
      expect(new Set(order).size, i.key).toBe(order.length);
      const conditionKeys = new Set((i.conditions ?? []).map((c) => c.key));
      for (const c of i.checkpoints) {
        if (c.superseded_by) expect(keys.has(c.superseded_by), i.key).toBe(true);
        for (const k of Object.keys(c.conditions ?? {})) expect(conditionKeys.has(k), `${i.key}.${k}`).toBe(true);
        for (const e of c.evidence ?? []) if (e.condition) expect(conditionKeys.has(e.condition), i.key).toBe(true);
      }
    }
  });

  it('agrees with the production lifecycle rules it will be judged by', () => {
    for (const i of expected.intentions) {
      for (const c of i.checkpoints) {
        for (const e of c.evidence ?? []) {
          expect(RELATION_TARGETS[e.relation], `${i.key}: ${e.relation} -> ${c.status}`).toContain(c.status);
        }
        const options = Object.values(c.conditions ?? {});
        if (options.length) {
          const combos = options.reduce<ConditionStatus[][]>((acc, opts) => acc.flatMap((a) => opts.map((o) => [...a, o])), [[]]);
          for (const combo of combos) expect(conditionsAllow(c.status, combo).ok, `${i.key} ${c.after}`).toBe(true);
        }
      }
    }
    expect(CONDITION_STATUSES).toContain('unknown');
  });

  it('keeps distinct-but-similar intentions apart', () => {
    const mri = expected.intentions.find((i) => i.key === 'mri-scheduling')!;
    const forbiddenCompletes = (mri.forbidden ?? []).filter((f) => f.type === 'evidence' && f.relation === 'completes');
    expect(forbiddenCompletes.map((f) => ('record' in f ? f.record : ''))).toContain(
      mri.checkpoints.find((c) => c.status === 'ready')!.evidence![0]!.record,
    );
  });
});

describe('separation of agent inputs from expected outcomes', () => {
  const agentFiles = filesUnder(path.join(SYNTHETIC_ROOT, DATASET));
  const agentText = agentFiles.map((f) => readFileSync(f, 'utf8')).join('\n');

  it('stores expected outcomes outside the agent-readable root', () => {
    expect(path.relative(SYNTHETIC_ROOT, EVALUATION_ROOT).startsWith('..')).toBe(true);
    expect(agentFiles.every((f) => f.endsWith('.json'))).toBe(true);
    expect(() => loadSyntheticDataset('../../evaluation/noa-lindqvist')).toThrow(/escapes the synthetic dataset root/);
  });

  it('contains no scenario labels, intention keys or answer vocabulary in agent-visible files', () => {
    expect(agentText).not.toMatch(/\bS\d{2}\b|\bDEMO\b/);
    for (const i of expected.intentions) expect(agentText, i.key).not.toContain(i.key);
    expect(agentText).not.toMatch(/\b(expected|scenario|evaluation|ground[ _-]?truth|label)\b/i);
  });

  it('puts no lifecycle vocabulary in agent-visible metadata', () => {
    const statusWords = /\b(active|waiting|ready|completed|postponed|superseded|withdrawn|unknown_status|conflicted)\b/i;
    for (const r of deliveries) expect(JSON.stringify(r.metadata), r.sourceRef).not.toMatch(statusWords);
  });

  it('never references the evaluation directory from production code', () => {
    const src = filesUnder(path.join(SYNTHETIC_ROOT, '../../server/src'));
    for (const f of src) expect(readFileSync(f, 'utf8'), f).not.toMatch(/evaluation|expected-outcomes/i);
  });
});

describe('synthetic-data hygiene', () => {
  it('marks every record and the dataset as synthetic', () => {
    expect(dataset.manifest.synthetic).toBe(true);
    for (const r of deliveries) expect(r.isSynthetic, r.sourceRef).toBe(true);
  });

  it('uses example domains for every address in content and headers', () => {
    for (const r of deliveries) {
      const text = `${r.content}\n${JSON.stringify(r.metadata)}`;
      for (const m of text.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g)) {
        expect(m[1], r.sourceRef).toMatch(/(^|\.)example\.(com|org|net)$/);
      }
    }
  });
});

describe('compatibility with the ingestion service', () => {
  let db: Db;
  beforeEach(() => {
    db = freshDb();
  });
  afterEach(() => db.close());

  const ingestAll = () => dataset.batches.flatMap((b) => b.records.map((r) => ({ batch: b.batch, ref: r.sourceRef, ...ingestRecord(db, r) })));

  it('ingests every batch, de-duplicating exactly the declared re-deliveries', () => {
    const results = ingestAll();
    const notCreated = results.filter((r) => !r.created).map((r) => [r.ref, r.batch]);
    expect(notCreated).toEqual(expected.ingestion.duplicates.map((d) => [d.record, d.again]));
    expect(count(db, 'records')).toBe(expected.ingestion.distinct_records);

    const rows = db.prepare('SELECT occurred_at, is_synthetic, metadata_json FROM records').all() as {
      occurred_at: string; is_synthetic: number; metadata_json: string;
    }[];
    for (const row of rows) {
      expect(row.occurred_at).toMatch(/Z$/);
      expect(row.is_synthetic).toBe(1);
      expect(JSON.parse(row.metadata_json).provenance).toBeDefined();
    }
  });

  it('creates nothing on repeated ingestion', () => {
    ingestAll();
    const before = ['records', 'intentions', 'tasks', 'intention_transitions'].map((t) => count(db, t));
    expect(ingestAll().filter((r) => r.created)).toEqual([]);
    expect(['records', 'intentions', 'tasks', 'intention_transitions'].map((t) => count(db, t))).toEqual(before);
  });
});
