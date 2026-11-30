import { useMemo } from 'react';
import { fetchIntention, fetchIntentions, fetchTasks, type IntentionDetail, type TaskRow } from '../api.ts';
import { Crumb, EmptyState, ErrorNote, PageHeader, QuietMark, StatusWord, TextFilter, Wait } from '../components/ui.tsx';
import { useIntentionDetails } from '../hooks/useIntentionDetails.ts';
import { usePoll } from '../hooks/usePoll.ts';
import { laterMentions, planHeadline } from '../lib/discoveries.ts';
import { formatDateTime } from '../lib/format.ts';
import {
  conditionTone,
  humanize,
  intentionTone,
  PLAN_GROUPS,
  planLabel,
  relationLabel,
  statusesForFilter,
} from '../lib/labels.ts';
import { href, navigate } from '../lib/route.ts';

export function IntentionsPage({ status }: { status?: string }) {
  const load = useMemo(() => () => fetchIntentions({ limit: 100 }), []);
  const loadTasks = useMemo(() => () => fetchTasks({ limit: 100 }), []);
  const { data, error } = usePoll(load, 6000);
  const tasks = usePoll(loadTasks, 8000);
  const allowed = statusesForFilter(status);
  const items = (data?.items ?? []).filter((i) => !allowed || allowed.includes(i.status));
  const details = useIntentionDetails(items.map((i) => i.id), 40);
  const taskByIntention = new Map<string, TaskRow>();
  for (const t of tasks.data?.items ?? []) {
    if (t.status === 'done' || t.status === 'cancelled') continue;
    if (!taskByIntention.has(t.intentionId)) taskByIntention.set(t.intentionId, t);
  }

  return (
    <div className="max-w-xl">
      <PageHeader
        kicker="My plans"
        title="What you're in the middle of"
        description="The next action, or what we're still waiting for — from your notes."
      />
      <TextFilter
        value={status ?? ''}
        options={[{ value: '', label: 'All' }, ...PLAN_GROUPS.map((g) => ({ value: g.id, label: g.label }))]}
        onChange={(value) => navigate({ name: 'intentions', status: value || undefined })}
      />
      {error && (
        <div className="mt-6">
          <ErrorNote message={error} />
        </div>
      )}
      {data && items.length === 0 ? (
        <div className="mt-8">
          <EmptyState title="Nothing in this list" body="On Home, write a clear plan — something you actually intend to do." />
        </div>
      ) : (
        <ul className="mt-8 flex flex-col gap-8">
          {items.map((item) => {
            const head = planHeadline(details.get(item.id), taskByIntention.get(item.id));
            const kicker = head.kind === 'wait' ? 'Waiting for' : head.kind === 'do' ? 'Do next' : planLabel(item.status);
            return (
              <li key={item.id}>
                <a href={href({ name: 'intention', id: item.id })} className="le-panel le-row block px-5 py-4">
                  <p className="le-kicker">{kicker}</p>
                  <p className="mt-2 le-card text-ink">{head.primary}</p>
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function IntentionDetailPage({ id }: { id: string }) {
  const load = useMemo(() => () => fetchIntention(id), [id]);
  const { data, error } = usePoll(load, 5000);
  if (error) return <ErrorNote message={error} />;
  if (!data) return <Wait />;
  return <IntentionView intention={data} />;
}

function IntentionView({ intention }: { intention: IntentionDetail }) {
  const waitingOn = intention.conditions.find((c) => c.status !== 'met');
  const next = intention.tasks.find((t) => t.status !== 'done' && t.status !== 'cancelled');
  const saw = laterMentions(intention);
  return (
    <article className="max-w-xl">
      <Crumb href={href({ name: 'intentions' })}>My plans</Crumb>
      <div className="flex flex-col gap-8">
      <header className="le-find">
        <StatusWord tone={intentionTone(intention.status)}>{planLabel(intention.status)}</StatusWord>
        {intention.status === 'ready' && next ? (
          <>
            <p className="le-kicker mt-4">Do next</p>
            <h1 className="le-title mt-2">{next.title}</h1>
            <p className="mt-3 le-support text-muted">{intention.title}</p>
          </>
        ) : waitingOn ? (
          <>
            <p className="le-kicker mt-4">Waiting for</p>
            <h1 className="le-title mt-2">{waitingOn.description}</h1>
            <p className="mt-3 le-support text-muted">{intention.title}</p>
          </>
        ) : (
          <h1 className="le-title mt-3">{intention.title}</h1>
        )}
      </header>

      {saw.length > 0 && (
        <aside className="le-panel px-5 py-5">
          <p className="le-kicker">Not closed</p>
          <p className="mt-2 le-body">
            I linked a later note as “noted, not closed.” Typed notes cannot finish a plan until you confirm. Write it again on Home if you meant it is done — I will ask first.
          </p>
          <blockquote className="le-quote mt-3">{saw[0]?.excerpt}</blockquote>
        </aside>
      )}

      <section className="le-panel px-5 py-5">
        <h2 className="le-kicker">From your notes</h2>
        {intention.evidence.length === 0 ? (
          <p className="mt-3 le-support text-muted">No notes linked yet.</p>
        ) : (
          <ol className="mt-4 space-y-5">
            {[...intention.evidence]
              .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
              .map((ev) => (
                <li key={ev.id}>
                  <p className="le-caption text-muted">
                    {relationLabel(ev.relation)}
                    <span className="mx-2 text-line">·</span>
                    <a className="le-link" href={href({ name: 'record', id: ev.recordId })}>
                      Open the note
                    </a>
                  </p>
                  <blockquote className="le-quote mt-2">{ev.excerpt}</blockquote>
                </li>
              ))}
          </ol>
        )}
      </section>
      </div>

      <details className="mt-8">
        <summary className="cursor-pointer le-support text-muted hover:text-ink">Earlier changes</summary>
        <div className="mt-4 space-y-6 le-support">
          {intention.conditions.map((c) => (
            <p key={c.id}>
              <QuietMark tone={conditionTone(c.status)}>{humanize(c.status)}</QuietMark>
              <span className="ml-2">{c.description}</span>
            </p>
          ))}
          {intention.transitions.map((tr) => (
            <p key={tr.id} className="text-muted">
              {planLabel(tr.fromStatus)} → {planLabel(tr.toStatus)} · {formatDateTime(tr.createdAt)}
            </p>
          ))}
          <p className="text-muted">Updated {formatDateTime(intention.updatedAt)}</p>
        </div>
      </details>
    </article>
  );
}

