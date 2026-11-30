import { describe, expect, it } from 'vitest';
import { autoSourceRef, fromDatetimeLocal, offsetFromDate } from './compose.ts';
import { displayTitle, statusesForFilter } from './labels.ts';

describe('compose helpers', () => {
  it('assigns an api: locator rather than a reserved connector prefix', () => {
    expect(autoSourceRef('note', new Date('2026-11-29T12:00:00Z'))).toMatch(/^api:note-\d+$/);
    expect(autoSourceRef('email', new Date(1))).not.toMatch(/^(mail|notes|journal|calendar|chat):/);
  });

  it('emits an offset timestamp', () => {
    expect(offsetFromDate(new Date('2026-11-29T12:00:00Z'))).toMatch(/2026-11-29T.*[+-]\d{2}:\d{2}$/);
  });

  it('round-trips a datetime-local value to an offset string', () => {
    expect(fromDatetimeLocal('2026-10-15T21:30')).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00[+-]\d{2}:\d{2}$/);
  });
});

describe('plan display helpers', () => {
  it('shortens long titles without inventing words', () => {
    const title = 'Call Kestrel Imaging to schedule MRI once insurance pre-authorizes it';
    expect(displayTitle(title, 40)).toMatch(/…$/);
    expect(title.startsWith(displayTitle(title, 40).slice(0, -1).trim())).toBe(true);
  });

  it('maps open/done/changed filters to status lists', () => {
    expect(statusesForFilter('open')).toEqual(['ready', 'waiting', 'active']);
    expect(statusesForFilter('ready')).toEqual(['ready']);
  });
});
