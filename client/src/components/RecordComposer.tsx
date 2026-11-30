import { useState } from 'react';
import { ApiError, ingestRecords } from '../api.ts';
import { Button, ErrorNote, Field, inputClass } from './ui.tsx';
import { RECORD_KINDS, autoSourceRef, fromDatetimeLocal, offsetFromDate, toDatetimeLocal, type RecordKind } from '../lib/compose.ts';
import { href } from '../lib/route.ts';

export function RecordComposer({
  compact,
  onSaved,
}: {
  compact?: boolean;
  onSaved?: (recordId: string) => void;
}) {
  const [kind, setKind] = useState<RecordKind>('note');
  const [content, setContent] = useState('');
  const [earlier, setEarlier] = useState(false);
  const [when, setWhen] = useState(() => toDatetimeLocal());
  const [advanced, setAdvanced] = useState(false);
  const [author, setAuthor] = useState('');
  const [sourceRef, setSourceRef] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    setSavedId(null);
    const at = new Date();
    try {
      const result = await ingestRecords({
        sourceType: kind,
        sourceRef: sourceRef.trim() || autoSourceRef(kind, at),
        content: content.trim(),
        occurredAt: earlier ? fromDatetimeLocal(when) : offsetFromDate(at),
        ...(author.trim() ? { author: author.trim() } : {}),
      });
      const id = result.items[0]?.recordId;
      setContent('');
      setAuthor('');
      setSourceRef('');
      setEarlier(false);
      setWhen(toDatetimeLocal());
      if (id) {
        setSavedId(id);
        onSaved?.(id);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className={compact ? 'space-y-2.5' : 'space-y-4'}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label className="block">
        <span className="sr-only">What happened</span>
        <textarea
          className={`${inputClass} ${compact ? 'min-h-[3.25rem]' : 'min-h-[8.5rem]'}`}
          placeholder={compact ? 'What happened…' : 'Write the commitment, change of plan, or note you want Loose Ends to remember…'}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          required
        />
      </label>

      <button
        type="button"
        className="le-caption text-muted hover:text-ink"
        onClick={() => setAdvanced((v) => !v)}
      >
        {advanced ? 'Hide details' : 'More details'}
      </button>

      {advanced && (
        <div className="space-y-3 border-t border-line pt-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex items-center gap-2 le-support text-muted">
              Kind
              <select className="le-control" value={kind} onChange={(e) => setKind(e.target.value as RecordKind)}>
                {RECORD_KINDS.map((k) => (
                  <option key={k.value} value={k.value}>
                    {k.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 le-support text-muted">
              <input type="checkbox" checked={earlier} onChange={(e) => setEarlier(e.target.checked)} />
              This happened earlier
            </label>
            {earlier && (
              <input type="datetime-local" className="le-control" value={when} onChange={(e) => setWhen(e.target.value)} />
            )}
          </div>
          <Field label="Author (optional)">
            <input className={inputClass} value={author} onChange={(e) => setAuthor(e.target.value)} />
          </Field>
          <Field label="Reference (optional, assigned automatically if blank)">
            <input
              className={inputClass}
              value={sourceRef}
              onChange={(e) => setSourceRef(e.target.value)}
              placeholder={autoSourceRef(kind)}
            />
          </Field>
        </div>
      )}

      <p className="le-caption text-muted">
        {compact
          ? 'I will ask before closing a plan from a note you type.'
          : 'I will ask before closing a plan from a note you type.'}
      </p>

      {error && <ErrorNote message={error} />}
      {savedId && !compact && (
        <p className="le-support text-mint">
          Saved.{' '}
          <a className="le-link" href={href({ name: 'record', id: savedId })}>
            Open the note
          </a>
        </p>
      )}

      <Button type="submit" disabled={busy || !content.trim()}>
        {compact ? 'Save' : 'Save note'}
      </Button>
    </form>
  );
}
