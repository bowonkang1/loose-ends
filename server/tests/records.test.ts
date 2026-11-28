import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/connection.ts';
import { contentHash, ingestRecord } from '../src/services/records.ts';
import { count, freshDb } from './helpers.ts';

let db: Db;
beforeEach(() => {
  db = freshDb();
});
afterEach(() => db.close());

const base = {
  sourceType: 'email' as const,
  sourceRef: 'msg-001@example.com',
  content: 'Reminder: renew the passport before June.',
  occurredAt: '2026-03-01T09:00:00Z',
  isSynthetic: true,
};

describe('record ingestion identity', () => {
  it('is idempotent for the same source, locator, time and content', () => {
    const first = ingestRecord(db, base);
    const again = ingestRecord(db, base);
    expect(first.created).toBe(true);
    expect(again).toEqual({ id: first.id, created: false, queued: false });
    expect(first.id).toMatch(/^rec_[0-9a-f-]{36}$/);
    expect(count(db, 'records')).toBe(1);
  });

  it('keeps identical content from different sources, locators or times as distinct records', () => {
    ingestRecord(db, base);
    ingestRecord(db, { ...base, sourceType: 'note' });
    ingestRecord(db, { ...base, sourceRef: 'msg-002@example.com' });
    ingestRecord(db, { ...base, occurredAt: '2026-04-01T09:00:00Z' });
    expect(count(db, 'records')).toBe(4);
  });

  it('preserves an edited version of the same source as a new record', () => {
    const v1 = ingestRecord(db, { ...base, sourceType: 'note', sourceRef: 'notes/todo.md', occurredAt: undefined });
    const v2 = ingestRecord(db, { ...base, sourceType: 'note', sourceRef: 'notes/todo.md', occurredAt: undefined, content: 'Passport renewed.' });
    expect(v2.id).not.toBe(v1.id);
    expect(db.prepare('SELECT content FROM records WHERE id = ?').get(v1.id)).toEqual({ content: base.content });
  });

  it('treats a missing timestamp as part of the identity, not as distinct-every-time', () => {
    const a = ingestRecord(db, { ...base, occurredAt: undefined });
    const b = ingestRecord(db, { ...base, occurredAt: undefined });
    expect(b).toEqual({ id: a.id, created: false, queued: false });
  });

  it('normalizes line endings in the content hash', () => {
    expect(contentHash('a\r\nb')).toBe(contentHash('a\nb'));
  });

  it('reports invalid input by field name without echoing content', () => {
    expect(() => ingestRecord(db, { ...base, sourceRef: '', content: 'secret-ish text' })).toThrow(/Invalid input at: sourceRef$/);
  });
});
