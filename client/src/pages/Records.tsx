import { useEffect, useMemo, useState } from 'react';
import { fetchRecord, fetchRecords, type StoredRecord } from '../api.ts';
import { Crumb, EmptyState, ErrorNote, PageHeader, TextFilter, Wait } from '../components/ui.tsx';
import { usePoll } from '../hooks/usePoll.ts';
import { formatDateTime } from '../lib/format.ts';
import { displayTitle, humanize } from '../lib/labels.ts';
import { noteBody } from '../lib/notes.ts';
import { href, navigate } from '../lib/route.ts';

export function RecordsPage(props: { adapter?: string; sourceType?: string; queueStatus?: string }) {
  const load = useMemo(
    () => () => fetchRecords({ adapter: props.adapter, sourceType: props.sourceType, queueStatus: props.queueStatus, limit: 100 }),
    [props.adapter, props.sourceType, props.queueStatus],
  );
  const { data, error } = usePoll(load, 6000);
  const previews = useRecordPreviews((data?.items ?? []).map((item) => item.id));

  return (
    <div className="max-w-xl">
      <PageHeader
        kicker="Notes"
        title="Everything you've given me"
        description="Kept as written. I don't treat a pasted note as proof from email or a calendar."
      />
      <TextFilter
        value={props.adapter ?? ''}
        options={[
          { value: '', label: 'All' },
          { value: 'api', label: 'You added' },
          { value: 'synthetic', label: 'Example' },
          { value: 'inbox', label: 'File drop' },
        ]}
        onChange={(value) =>
          navigate({
            name: 'records',
            adapter: value || undefined,
            sourceType: props.sourceType,
            queueStatus: props.queueStatus,
          })
        }
      />
      {error && (
        <div className="mt-6">
          <ErrorNote message={error} />
        </div>
      )}
      {data && data.items.length === 0 ? (
        <div className="mt-8">
          <EmptyState title="No notes yet" body="Add one on Home. This is not connected to your mail or calendar." />
        </div>
      ) : (
        <ul className="mt-8 flex flex-col gap-8">
          {data?.items.map((item) => (
            <li key={item.id}>
              <a href={href({ name: 'record', id: item.id })} className="le-panel le-row block px-5 py-4">
                <p className="le-card text-ink">
                  {item.title || previews.get(item.id) || 'Note'}
                </p>
                <p className="mt-2 le-caption text-muted">
                  {adapterLabel(item.trusted.adapter)}
                  {item.queue ? ` · ${queueLabel(item.queue.status)}` : ''}
                  {' · '}
                  {formatDateTime(item.occurredAt ?? item.ingestedAt)}
                </p>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function RecordDetailPage({ id }: { id: string }) {
  const load = useMemo(() => () => fetchRecord(id), [id]);
  const { data, error } = usePoll(load, 8000);
  if (error) return <ErrorNote message={error} />;
  if (!data) return <Wait />;
  return <RecordView record={data} />;
}

function RecordView({ record }: { record: StoredRecord }) {
  const title = record.title?.trim() || firstLine(record.content);
  const body = noteBody(record.content, title);
  return (
    <article className="max-w-xl">
      <Crumb href={href({ name: 'records' })}>Notes</Crumb>
      <div className="flex flex-col gap-8">
      <header className="le-find">
        <p className="le-kicker">Note</p>
        <h1 className="le-title mt-3">{title}</h1>
        <p className="mt-2 le-support text-muted">
          {humanize(record.sourceType)} · {adapterLabel(record.trusted.adapter)}
          {record.isSynthetic ? ' · example' : ''}
          {record.queue ? ` · ${queueLabel(record.queue.status)}` : ''}
        </p>
      </header>

      {body && (
        <section className="le-panel px-5 py-5">
          <pre className="whitespace-pre-wrap font-sans le-body text-ink">{body}</pre>
        </section>
      )}
      </div>

      <details className="mt-8">
        <summary className="cursor-pointer le-support text-muted hover:text-ink">When and how this was saved</summary>
        <p className="mt-4 le-body text-ink">{trustLine(record)}</p>
        <dl className="mt-4 grid grid-cols-2 gap-x-8 gap-y-3 le-support">
          <Meta label="When" value={formatDateTime(record.occurredAt)} />
          <Meta label="Saved" value={formatDateTime(record.ingestedAt)} />
          <Meta label="Author" value={record.author || 'You'} />
          <Meta label="Reading" value={record.queue ? queueLabel(record.queue.status) : '—'} />
        </dl>
      </details>
    </article>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="le-caption text-muted">{label}</dt>
      <dd className="mt-0.5">{value}</dd>
    </div>
  );
}

function firstLine(content: string): string {
  return displayTitle(content.replace(/\s+/g, ' ').trim(), 88);
}

function useRecordPreviews(ids: string[]): Map<string, string> {
  const [map, setMap] = useState<Map<string, string>>(new Map());
  const key = ids.slice(0, 40).join(',');
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    Promise.all(
      key.split(',').map(async (id) => {
        try {
          const rec = await fetchRecord(id);
          return [id, firstLine(rec.content)] as const;
        } catch {
          return null;
        }
      }),
    ).then((rows) => {
      if (cancelled) return;
      const next = new Map<string, string>();
      for (const row of rows) if (row) next.set(row[0], row[1]);
      setMap(next);
    });
    return () => {
      cancelled = true;
    };
  }, [key]);
  return map;
}

function adapterLabel(adapter: string): string {
  if (adapter === 'synthetic') return 'example';
  if (adapter === 'api') return 'you added';
  if (adapter === 'inbox') return 'file drop';
  return adapter;
}

function queueLabel(status: string): string {
  if (status === 'pending') return 'Waiting to be read';
  if (status === 'processing') return 'Reading';
  if (status === 'processed') return 'Read';
  if (status === 'failed') return 'Could not read';
  return humanize(status);
}

function trustLine(record: StoredRecord): string {
  if (record.trusted.adapter === 'api') {
    return 'You typed this. Trust comes from where it came from, not the wording — I will not close a plan from it without asking.';
  }
  if (record.trusted.adapter === 'synthetic') {
    return 'This is an example note from the walkthrough, not something from your mail or calendar.';
  }
  if (record.trusted.adapter === 'inbox') {
    return 'Dropped as a file on this computer. Not Gmail, not a calendar.';
  }
  return 'Trust is assigned by where this came from, never by the wording of the note.';
}
