import { useEffect, useMemo, useState } from 'react';
import {
  decideProposal,
  fetchAgentRun,
  fetchAgentRuns,
  fetchAgentStatus,
  fetchIntentions,
  fetchIngestionStatus,
  fetchProposals,
  fetchRecord,
  fetchTasks,
  type AgentStatus,
  type IntentionDetail,
  type IntentionSummary,
  type ProposalRow,
  type TaskRow,
} from '../api.ts';
import { RecordComposer } from '../components/RecordComposer.tsx';
import { Button, ErrorNote, HowIWork } from '../components/ui.tsx';
import { useIntentionDetails } from '../hooks/useIntentionDetails.ts';
import { usePoll } from '../hooks/usePoll.ts';
import { buildDiscoveries, laterMentions, planHeadline } from '../lib/discoveries.ts';
import { planLabel } from '../lib/labels.ts';
import { readableSummary } from '../lib/run-outcome.ts';
import { href } from '../lib/route.ts';

export function HomePage() {
  const loadStatus = useMemo(() => () => fetchAgentStatus(), []);
  const loadIntentions = useMemo(() => () => fetchIntentions({ limit: 100 }), []);
  const loadProposals = useMemo(() => () => fetchProposals({ status: 'pending', limit: 20 }), []);
  const loadTasks = useMemo(() => () => fetchTasks({ limit: 100 }), []);
  const loadIngest = useMemo(() => () => fetchIngestionStatus(), []);
  const status = usePoll(loadStatus, 4000);
  const intentions = usePoll(loadIntentions, 6000);
  const proposals = usePoll(loadProposals, 4000);
  const tasks = usePoll(loadTasks, 8000);
  const ingest = usePoll(loadIngest, 6000);
  const [savedId, setSavedId] = useState<string | null>(null);

  const items = intentions.data?.items ?? [];
  const ready = items.filter((i) => i.status === 'ready' || i.status === 'active');
  const waiting = items.filter((i) => i.status === 'waiting');
  const pending = proposals.data?.items ?? [];
  const recordCount = ingest.data?.records.total ?? 0;
  const hasPlans = items.length > 0 || pending.length > 0;
  const loaded = Boolean(ingest.data && intentions.data);
  const empty = loaded && recordCount === 0 && !hasPlans;

  const previewIds = items.slice(0, 12).map((i) => i.id);
  const details = useIntentionDetails(previewIds);
  const taskByIntention = new Map<string, TaskRow>();
  for (const t of tasks.data?.items ?? []) {
    if (t.status === 'done' || t.status === 'cancelled') continue;
    if (!taskByIntention.has(t.intentionId)) taskByIntention.set(t.intentionId, t);
  }

  return (
    <div>
      {empty ? (
        <EmptyHome
          agent={status.data}
          error={status.error}
          onSaved={(id) => {
            setSavedId(id);
            intentions.reload();
            ingest.reload();
          }}
        />
      ) : (
        <PopulatedHome
          ready={ready}
          waiting={waiting}
          pending={pending}
          details={details}
          taskByIntention={taskByIntention}
          agent={status.data}
          error={status.error ?? intentions.error}
          savedId={savedId}
          onSaved={(id) => {
            setSavedId(id);
            intentions.reload();
            proposals.reload();
            ingest.reload();
          }}
          onDecided={() => {
            proposals.reload();
            intentions.reload();
          }}
        />
      )}
    </div>
  );
}

function EmptyHome({
  agent,
  error,
  onSaved,
}: {
  agent: AgentStatus | null;
  error: string | null;
  onSaved: (id: string) => void;
}) {
  return (
    <div className="max-w-xl">
      <p className="le-kicker">Loose Ends</p>
      <h1 className="le-display mt-3">I keep the wait. I tell you the next step.</h1>
      <p className="mt-4 le-body text-muted">Your notes hold unfinished plans. Loose Ends follows them as life changes.</p>
      <div className="mt-6">
        <HowIWork />
      </div>
      {error && (
        <div className="mt-6">
          <ErrorNote message={error} />
        </div>
      )}
      <div className="mt-8">
        <RecordComposer compact onSaved={onSaved} />
      </div>
      <p className="mt-8 le-caption text-muted">
        <a className="le-link" href={href({ name: 'guide' })}>
          See how it works
        </a>
        {agent && !agent.configured ? ' · Reading is off' : null}
      </p>
    </div>
  );
}

function PopulatedHome({
  ready,
  waiting,
  pending,
  details,
  taskByIntention,
  agent,
  error,
  savedId,
  onSaved,
  onDecided,
}: {
  ready: IntentionSummary[];
  waiting: IntentionSummary[];
  pending: ProposalRow[];
  details: Map<string, IntentionDetail>;
  taskByIntention: Map<string, TaskRow>;
  agent: AgentStatus | null;
  error: string | null;
  savedId: string | null;
  onSaved: (id: string) => void;
  onDecided: () => void;
}) {
  const reading = agent?.state === 'running' || agent?.state === 'pausing';
  const found = buildDiscoveries(
    [...details.values()],
    [],
    (id) => href({ name: 'intention', id }),
    (id) => href({ name: 'proposal', id }),
  );
  const [latest, ...earlier] = found;
  const covered = new Set(found.map((c) => c.intentionId));
  const extraReady = ready.filter((i) => !covered.has(i.id));
  const extraWaiting = waiting.filter((i) => !covered.has(i.id));
  const saw = latest ? laterMentions(details.get(latest.intentionId)) : [];
  const follow = latest ? taskByIntention.get(latest.intentionId) : undefined;
  const followTitle =
    follow && follow.status !== 'done' && follow.status !== 'cancelled' ? follow.title : null;
  const agentFollow = Boolean(latest?.byAgent && follow && followTitle && follow.createdAt >= latest.at);
  return (
    <div className="max-w-xl">
      <p className="mb-6 le-body text-muted">Your notes hold unfinished plans. Loose Ends follows them as life changes.</p>
      {error && <ErrorNote message={error} />}
      {reading && <p className="le-support text-accent">Reading your note…</p>}
      {savedId && <DiscoveryNote recordId={savedId} agent={agent} />}
      {!savedId && !reading && (
        <details className="mb-7">
          <summary className="cursor-pointer le-support text-muted hover:text-ink">How I work</summary>
          <div className="mt-3">
            <HowIWork />
          </div>
        </details>
      )}

      {pending.length > 0 && (
        <section className="mb-8">
          <p className="le-kicker">Needs a decision</p>
          <ul className="mt-3">
            {pending.slice(0, 6).map((p) => (
              <ReviewRow key={p.id} proposal={p} onDecided={onDecided} />
            ))}
          </ul>
        </section>
      )}

      {latest ? (
        <article className="le-find">
          <p className="le-kicker">{latest.changed}</p>
          <h1 className="le-title mt-4">
            <a href={latest.href} className="text-ink hover:text-accent">
              {latest.headline}
            </a>
          </h1>
          {followTitle && followTitle !== latest.headline && (
            <p className="mt-4 le-body">{agentFollow ? `I added a follow-up: ${followTitle}` : `Follow-up: ${followTitle}`}</p>
          )}
          {latest.byAgent && !(agentFollow && followTitle !== latest.headline) && (
            <p className="mt-3 le-caption text-muted">
              {agentFollow ? 'I added this follow-up from your notes.' : 'I updated this from your notes.'}
            </p>
          )}
          {latest.why && <blockquote className="le-quote mt-5">{latest.why}</blockquote>}
          {saw[0] && (
            <p className="mt-5 border-t border-line pt-4 le-support text-muted">
              A later note did not close this — I need your OK.
              {saw[0].excerpt && saw[0].excerpt !== latest.why ? (
                <span className="mt-2 block le-quote text-ink">{saw[0].excerpt}</span>
              ) : null}
            </p>
          )}
        </article>
      ) : (
        !pending.length && (
          <header className="mb-2">
            <p className="le-kicker">Home</p>
            <h1 className="le-title mt-2">Nothing new yet</h1>
            <p className="mt-2 le-body text-muted">Add a note when something changes.</p>
          </header>
        )
      )}

      {earlier.length > 0 && (
        <ul className="mt-8">
          {earlier.map((card) => (
            <li key={`${card.href}-${card.at}`} className="border-t border-line py-3.5">
              <a href={card.href} className="le-row -mx-2 block rounded-md px-2 py-1">
                <p className="le-body font-semibold">{card.headline}</p>
                <p className="mt-1 le-caption text-muted">{card.changed}</p>
                {card.why && <p className="mt-1 line-clamp-2 le-quote text-muted">{card.why}</p>}
              </a>
            </li>
          ))}
        </ul>
      )}

      {(extraReady.length > 0 || extraWaiting.length > 0) && (
        <section className="mt-10">
          {extraReady.length > 0 && (
            <>
              <p className="le-section">Do next</p>
              <PlanList items={extraReady} details={details} taskByIntention={taskByIntention} />
            </>
          )}
          {extraWaiting.length > 0 && (
            <div className={extraReady.length ? 'mt-8' : undefined}>
              <p className="le-section">Waiting for</p>
              <PlanList items={extraWaiting} details={details} taskByIntention={taskByIntention} />
            </div>
          )}
        </section>
      )}

      <section className="mt-10">
        <h2 className="le-kicker mb-3 font-semibold">A note</h2>
        <RecordComposer compact onSaved={onSaved} />
      </section>
    </div>
  );
}

function PlanList({
  items,
  details,
  taskByIntention,
}: {
  items: IntentionSummary[];
  details: Map<string, IntentionDetail>;
  taskByIntention: Map<string, TaskRow>;
}) {
  return (
    <ul className="mt-2 border-t border-line">
      {items.slice(0, 6).map((item) => {
        const head = planHeadline(details.get(item.id), taskByIntention.get(item.id));
        return (
          <li key={item.id} className="border-b border-line py-3">
            <a href={href({ name: 'intention', id: item.id })} className="le-row -mx-2 block rounded-md px-2 py-0.5 le-body font-semibold text-ink">
              {head.primary}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

function ReviewRow({ proposal, onDecided }: { proposal: ProposalRow; onDecided: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const act = async (decision: 'approve' | 'reject') => {
    setBusy(true);
    setErr(null);
    try {
      await decideProposal(proposal.id, decision);
      onDecided();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="border-b border-line py-3">
      <p className="le-body">
        Mark as {planLabel(proposal.toStatus).toLowerCase()}?
      </p>
      <p className="mt-1 line-clamp-2 le-support text-muted">“{proposal.excerpt}”</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button disabled={busy} onClick={() => void act('approve')}>
          Confirm
        </Button>
        <Button tone="quiet" disabled={busy} onClick={() => void act('reject')}>
          Keep as is
        </Button>
        <a className="le-link le-caption" href={href({ name: 'proposal', id: proposal.id })}>
          Details
        </a>
      </div>
      {err && <p className="mt-2 le-caption text-danger">{err}</p>}
    </li>
  );
}

function DiscoveryNote({ recordId, agent }: { recordId: string; agent: AgentStatus | null }) {
  const [text, setText] = useState('Saved. Waiting for me to read it…');
  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      try {
        const rec = await fetchRecord(recordId);
        const q = rec.queue?.status;
        if (q === 'failed') {
          if (!cancelled) setText('Saved, but I could not read it. Open Activity if you want to pause or try again.');
          return 'stop';
        }
        if (q && q !== 'processed') return 'wait';
        const runs = await fetchAgentRuns({ limit: 8 });
        const run = runs.items.find((r) => (r.recordIds ?? []).includes(recordId));
        if (run) {
          const detail = await fetchAgentRun(run.id);
          const recRow = detail.records.find((r) => r.recordId === recordId);
          const props = await fetchProposals({ status: 'pending', limit: 20 });
          const review = props.items.find((p) => p.recordId === recordId);
          if (!cancelled) {
            if (review) setText(`Needs a decision: mark as ${planLabel(review.toStatus).toLowerCase()}?`);
            else setText(readableSummary(recRow?.summary ?? run.summary, 'Read. No plan change recorded.'));
          }
          return 'stop';
        }
        if (q === 'processed') {
          if (!cancelled) {
            setText(
              agent && !agent.configured
                ? 'Saved. Reading is off, so I did not interpret it.'
                : 'Saved and read. No plan change from this note.',
            );
          }
          return 'stop';
        }
        return 'wait';
      } catch {
        return 'wait';
      }
    };
    let n = 0;
    const id = window.setInterval(() => {
      void tick().then((r) => {
        n += 1;
        if (r === 'stop' || n > 24) window.clearInterval(id);
      });
    }, 2500);
    void tick();
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [recordId, agent]);
  return (
    <p className="mb-8 max-w-xl le-support text-mint" role="status">
      {text}
    </p>
  );
}

