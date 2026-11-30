import { describe, expect, it } from 'vitest';
import { noteBody } from './notes.ts';

describe('noteBody', () => {
  it('drops a title that repeats the whole note or its first line', () => {
    expect(noteBody('MRI is complete.', 'MRI is complete.')).toBe('');
    expect(noteBody('MRI is complete.\nFollow-up in 2 weeks.', 'MRI is complete.')).toBe('Follow-up in 2 weeks.');
  });

  it('keeps content that is not the title', () => {
    expect(noteBody('The full note.', null)).toBe('The full note.');
    expect(noteBody('A longer note that merely starts similarly.', 'Pottery')).toBe(
      'A longer note that merely starts similarly.',
    );
  });
});
