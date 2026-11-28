import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compareChronology } from '../src/agent/lifecycle.ts';
import type { Db } from '../src/db/connection.ts';
import { compareInstants, latestUtc, parseInstant, toUtcIso } from '../src/lib/time.ts';
import { applyIntentionChange, createIntention } from '../src/services/intentions.ts';
import { ingestRecord } from '../src/services/records.ts';
import { addRecord, count, freshDb, statusOf } from './helpers.ts';

// 10:00 at +09:00 is 01:00Z: chronologically EARLIER than 02:00Z, though it sorts later as a string.
const TOKYO_EARLY = '2026-03-01T10:00:00+09:00';
const UTC_LATER = '2026-03-01T02:00:00Z';

const INVALID = [
  'not a date',
  'March 1, 2026', // free text that Date.parse accepts
  '2026-03-01T09:00:00', // no offset: would be read in the machine's local zone
  '2026-03-01', // date only
  '2026-02-30T00:00:00Z', // impossible day that Date.parse rolls over to Mar 2
  '2026-13-01T00:00:00Z',
  '2026-03-01T24:00:00Z',
  '2026-03-01T09:60:00Z',
  '2026-03-01T09:00:00+24:00',
  '',
];

describe('strict timestamps', () => {
  it('normalizes valid timestamps with any offset to UTC', () => {
    expect(toUtcIso(TOKYO_EARLY)).toBe('2026-03-01T01:00:00.000Z');
    expect(toUtcIso('2026-02-28T20:30:00-05:00')).toBe('2026-03-01T01:30:00.000Z');
    expect(toUtcIso('2026-03-01T04:30:00.123456+05:30')).toBe('2026-02-28T23:00:00.123Z');
    expect(toUtcIso('2028-02-29T00:00:00Z')).toBe('2028-02-29T00:00:00.000Z'); // leap day
  });

  it.each(INVALID)('treats %j as invalid rather than guessing', (value) => {
    expect(parseInstant(value)).toBeNull();
    expect(toUtcIso(value)).toBeNull();
  });

  it('compares instants, not strings, across offsets', () => {
    expect(TOKYO_EARLY > UTC_LATER).toBe(true); // the old string comparison got this wrong
    expect(compareInstants(TOKYO_EARLY, UTC_LATER)).toBe(-1);
    expect(compareInstants('2026-03-01T10:00:00+09:00', '2026-03-01T01:00:00Z')).toBe(0);
    expect(compareInstants(TOKYO_EARLY, 'garbage')).toBeNull();
    expect(latestUtc([UTC_LATER, TOKYO_EARLY, 'garbage', null])).toBe('2026-03-01T02:00:00.000Z');
    expect(latestUtc(['garbage', null])).toBeNull();
  });

  it('reports chronology as unknown when either timestamp is missing or invalid', () => {
    const at = (occurredAt: string | null) => ({ occurredAt, reliability: 'high' as const });
    expect(compareChronology(at(UTC_LATER), at(TOKYO_EARLY))).toBe('older');
    expect(compareChronology(at(TOKYO_EARLY), at(UTC_LATER))).toBe('newer');
    expect(compareChronology(at('2026-03-01T10:00:00+09:00'), at('2026-03-01T01:00:00Z'))).toBe('same');
    expect(compareChronology(at('2026-02-30T00:00:00Z'), at(UTC_LATER))).toBe('unknown');
    expect(compareChronology(at(null), at(UTC_LATER))).toBe('unknown');
  });
});

describe('timestamps in services', () => {
  let db: Db;
  beforeEach(() => {
    db = freshDb();
  });
  afterEach(() => db.close());

  const lastEvidenceAt = (id: string) =>
    (db.prepare('SELECT last_evidence_at FROM intentions WHERE id = ?').get(id) as { last_evidence_at: string | null }).last_evidence_at;

  function intentionFrom(occurredAt: string) {
    const rec = addRecord(db, 'I will renew the passport.', { occurredAt });
    return createIntention(db, { title: 'Renew passport', actor: 'agent', reason: 'r', origin: { recordId: rec, excerpt: 'renew the passport' } }).intentionId;
  }

  it('stores record times in UTC and keeps a non-UTC original in metadata', () => {
    const { id } = ingestRecord(db, { sourceType: 'email', sourceRef: 'm1', content: 'c', occurredAt: TOKYO_EARLY });
    const row = db.prepare('SELECT occurred_at, metadata_json FROM records WHERE id = ?').get(id) as { occurred_at: string; metadata_json: string };
    expect(row.occurred_at).toBe('2026-03-01T01:00:00.000Z');
    expect(JSON.parse(row.metadata_json)).toEqual({ occurred_at_original: TOKYO_EARLY });
  });

  it('gives one identity to the same instant written with different offsets', () => {
    const a = ingestRecord(db, { sourceType: 'email', sourceRef: 'm1', content: 'c', occurredAt: TOKYO_EARLY });
    const b = ingestRecord(db, { sourceType: 'email', sourceRef: 'm1', content: 'c', occurredAt: '2026-03-01T01:00:00Z' });
    expect(b).toEqual({ id: a.id, created: false, queued: false });
    expect(count(db, 'records')).toBe(1);
  });

  it.each(INVALID.filter(Boolean))('rejects invalid record timestamp %j by field name', (occurredAt) => {
    expect(() => ingestRecord(db, { sourceType: 'note', sourceRef: 'n', content: 'c', occurredAt })).toThrow(/Invalid input at: occurredAt$/);
  });

  it('advances last_evidence_at by actual chronology across offsets', () => {
    const id = intentionFrom(UTC_LATER);
    expect(lastEvidenceAt(id)).toBe('2026-03-01T02:00:00.000Z');

    // String-greater but chronologically earlier: must not move last_evidence_at backwards.
    const earlier = addRecord(db, 'Passport renewal is still on my list.', { occurredAt: TOKYO_EARLY });
    applyIntentionChange(db, {
      intentionId: id, actor: 'agent', reason: 'r', expectedStatus: 'active',
      evidence: [{ recordId: earlier, relation: 'mentions', excerpt: 'Passport renewal' }],
    });
    expect(lastEvidenceAt(id)).toBe('2026-03-01T02:00:00.000Z');

    const later = addRecord(db, 'Passport renewal form mailed.', { occurredAt: '2026-03-01T12:00:00+09:00' }); // 03:00Z
    applyIntentionChange(db, {
      intentionId: id, actor: 'agent', reason: 'r', expectedStatus: 'active',
      evidence: [{ recordId: later, relation: 'mentions', excerpt: 'Passport renewal' }],
    });
    expect(lastEvidenceAt(id)).toBe('2026-03-01T03:00:00.000Z');
  });

  it('ignores invalid legacy timestamps instead of letting them win a string comparison', () => {
    const id = intentionFrom(UTC_LATER);
    db.prepare("INSERT INTO records (id, source_type, source_ref, content, content_hash, occurred_at) VALUES ('legacy', 'note', 'legacy:1', 'Passport stuff', 'h', 'zzzz-not-a-date')").run();
    applyIntentionChange(db, {
      intentionId: id, actor: 'agent', reason: 'r', expectedStatus: 'active',
      evidence: [{ recordId: 'legacy', relation: 'mentions', excerpt: 'Passport stuff' }],
    });
    expect(lastEvidenceAt(id)).toBe('2026-03-01T02:00:00.000Z');
  });

  it('rejects older evidence even when its local time string sorts later', () => {
    const rec = addRecord(db, 'I will renew the passport.', { occurredAt: UTC_LATER, reliability: 'high' });
    const id = createIntention(db, { title: 'Renew passport', actor: 'agent', reason: 'r', origin: { recordId: rec, excerpt: 'renew the passport' } }).intentionId;
    const earlier = addRecord(db, 'Passport renewed already.', { occurredAt: TOKYO_EARLY, reliability: 'high' });
    expect(() =>
      applyIntentionChange(db, {
        intentionId: id, actor: 'agent', reason: 'r', expectedStatus: 'active',
        evidence: [{ recordId: earlier, relation: 'completes', excerpt: 'Passport renewed' }],
        transition: { to: 'completed', basedOn: 0 },
      }),
    ).toThrow(/older than the evidence/);
    expect(statusOf(db, id)).toBe('active');
  });

  it('normalizes intention timestamps and rejects invalid ones', () => {
    const rec = addRecord(db, 'Renew passport by spring.');
    const { intentionId } = createIntention(db, {
      title: 'Renew passport', actor: 'user', reason: 'r', dueAt: '2026-04-01T09:00:00+09:00',
      origin: { recordId: rec, excerpt: 'Renew passport' },
    });
    expect(db.prepare('SELECT due_at FROM intentions WHERE id = ?').get(intentionId)).toEqual({ due_at: '2026-04-01T00:00:00.000Z' });
    expect(() =>
      applyIntentionChange(db, {
        intentionId, actor: 'user', reason: 'later', expectedStatus: 'active',
        transition: { to: 'postponed', postponedUntil: '2026-02-30T00:00:00Z' },
      }),
    ).toThrow(/Invalid input at: transition.postponedUntil/);
  });
});
