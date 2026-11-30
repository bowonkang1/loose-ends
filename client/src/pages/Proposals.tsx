import { useMemo, useState } from 'react';
import { ApiError, decideProposal, fetchProposal, fetchProposals, type ProposalDetail } from '../api.ts';
import { Button, Crumb, EmptyState, ErrorNote, Field, PageHeader, QuietMark, TextFilter, Wait, inputClass } from '../components/ui.tsx';
import { usePoll } from '../hooks/usePoll.ts';
import { formatDateTime } from '../lib/format.ts';
import { humanize, intentionTone, planLabel, relationLabel, relationTone, reliabilityLabel } from '../lib/labels.ts';
import { href, navigate } from '../lib/route.ts';

export function ProposalsPage({ status }: { status?: string }) {
  const load = useMemo(() => () => fetchProposals({ status: status || undefined, limit: 50 }), [status]);
  const { data, error } = usePoll(load, 4000);

  return (
    <div className="max-w-xl">
      <PageHeader
        kicker="Needs your review"
        title="I need your OK"
        description="A note you typed is unverified. I can suggest that a plan is done, dropped, or replaced — I will not change it until you confirm."
      />
      <TextFilter
        value={status ?? ''}
        options={[
          { value: 'pending', label: 'Waiting' },
          { value: 'applied', label: 'Confirmed' },
          { value: 'rejected', label: 'Kept as is' },
          { value: 'stale', label: 'Out of date' },
          { value: '', label: 'All' },
        ]}
        onChange={(value) => navigate({ name: 'proposals', status: value || undefined })}
      />
      {error && (
        <div className="mt-6">
          <ErrorNote message={error} />
        </div>
      )}
      {data && data.items.length === 0 ? (
        <EmptyState
          title={status === 'pending' || !status ? 'Nothing to review' : 'Nothing in this list'}
          body="I will not close a plan from an unverified note on my own. When I need you, it shows up here with the exact words I used."
        />
      ) : (
        <ul className="mt-6 space-y-3">
          {data?.items.map((item) => (
            <li key={item.id}>
              <a href={href({ name: 'proposal', id: item.id })} className="le-panel le-row block px-5 py-4">
                <div className="flex flex-wrap items-baseline justify-between gap-3">
                  <span className="le-card">
                    {planLabel(item.fromStatus)} → {planLabel(item.toStatus)}
                  </span>
                  <QuietMark tone={item.status === 'pending' ? 'amber' : item.status === 'applied' ? 'mint' : 'muted'}>
                    {item.status === 'pending'
                      ? 'Waiting'
                      : item.status === 'applied'
                        ? 'Confirmed'
                        : item.status === 'rejected'
                          ? 'Kept as is'
                          : item.status === 'stale'
                            ? 'Out of date'
                            : humanize(item.status)}
                  </QuietMark>
                </div>
                <p className="le-quote mt-3">“{item.excerpt}”</p>
                <p className="mt-1.5 le-caption text-muted">{formatDateTime(item.createdAt)}</p>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ProposalDetailPage({ id }: { id: string }) {
  const load = useMemo(() => () => fetchProposal(id), [id]);
  const { data, error, reload } = usePoll(load, 4000);
  if (error) return <ErrorNote message={error} />;
  if (!data) return <Wait />;
  return <ProposalView proposal={data} onChanged={reload} />;
}

function ProposalView({ proposal, onChanged }: { proposal: ProposalDetail; onChanged: () => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const decide = async (decision: 'approve' | 'reject') => {
    setBusy(true);
    setMessage(null);
    try {
      await decideProposal(proposal.id, decision, note.trim() || undefined);
      onChanged();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'stale_proposal') {
        setMessage(err.message);
        onChanged();
      } else {
        setMessage(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="max-w-xl">
      <Crumb href={href({ name: 'proposals', status: 'pending' })}>Needs your review</Crumb>
      <header className="le-find">
        <QuietMark tone={proposal.status === 'pending' ? 'amber' : proposal.status === 'applied' ? 'mint' : 'muted'}>
          {proposal.status === 'pending'
            ? 'Waiting for you'
            : proposal.status === 'applied'
              ? 'Confirmed'
              : proposal.status === 'rejected'
                ? 'Kept as is'
                : proposal.status === 'stale'
                  ? 'Out of date'
                  : humanize(proposal.status)}
        </QuietMark>
        <h1 className="le-title mt-2.5">
          {planLabel(proposal.fromStatus)} → {planLabel(proposal.toStatus)}
        </h1>
        <p className="le-lede mt-2">{proposal.rationale}</p>
      </header>

      <blockquote className="mt-8 border-l border-accent pl-4 le-quote">
        “{proposal.excerpt}”
      </blockquote>

      <dl className="mt-8 grid grid-cols-2 gap-x-8 gap-y-4 le-support">
        <div>
          <dt className="le-caption text-muted">Plan</dt>
          <dd className="mt-0.5">
            {proposal.intention ? (
              <a className="le-link" href={href({ name: 'intention', id: proposal.intention.id })}>
                {proposal.intention.title}
              </a>
            ) : (
              proposal.intentionId
            )}
            {proposal.intention && (
              <span className={`ml-1.5 ${intentionTone(proposal.intention.status) === 'mint' ? 'text-mint' : 'text-muted'}`}>
                {planLabel(proposal.intention.status)}
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt className="le-caption text-muted">Note</dt>
          <dd className="mt-0.5">
            {proposal.record ? (
              <a className="le-link" href={href({ name: 'record', id: proposal.record.id })}>
                Open the note
              </a>
            ) : (
              '—'
            )}
          </dd>
        </div>
        <div>
          <dt className="le-caption text-muted">How sure</dt>
          <dd className="mt-0.5">{proposal.record ? reliabilityLabel(proposal.record.reliability) : '—'}</dd>
        </div>
        <div>
          <dt className="le-caption text-muted">From</dt>
          <dd className="mt-0.5">
            {proposal.record?.adapter === 'api'
              ? 'You added'
              : proposal.record?.adapter === 'synthetic'
                ? 'Example'
                : proposal.record
                  ? proposal.record.adapter
                  : '—'}
          </dd>
        </div>
        <div>
          <dt className="le-caption text-muted">How I read it</dt>
          <dd className="mt-0.5">
            <QuietMark tone={relationTone(proposal.relation)}>{relationLabel(proposal.relation)}</QuietMark>
          </dd>
        </div>
      </dl>

      {proposal.status === 'pending' ? (
        <form
          className="mt-10 space-y-4 border-t border-line pt-8"
          onSubmit={(e) => {
            e.preventDefault();
            void decide('approve');
          }}
        >
          <Field label="Note (optional)">
            <textarea className={inputClass} rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
          </Field>
          {message && <ErrorNote message={message} />}
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>
              Confirm
            </Button>
            <Button tone="quiet" disabled={busy} onClick={() => void decide('reject')}>
              Keep as is
            </Button>
          </div>
          <p className="le-caption text-muted">
            Confirm only if this is still true. If the plan already moved, I will mark this out of date instead of changing it twice.
          </p>
        </form>
      ) : (
        <p className="mt-8 le-support text-muted">
          Decided {formatDateTime(proposal.decidedAt)}
          {proposal.decisionNote ? ` · ${proposal.decisionNote}` : ''}
          {message ? ` · ${message}` : ''}
        </p>
      )}
    </article>
  );
}
