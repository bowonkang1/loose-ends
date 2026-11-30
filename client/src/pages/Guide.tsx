import { useMemo, useState } from 'react';
import {
  ApiError,
  deliverNextDemoBatch,
  fetchAgentStatus,
  fetchIngestionStatus,
  fetchIntentions,
  fetchProposals,
} from '../api.ts';
import { ThreadProgress } from '../components/BrandMark.tsx';
import { Button, ErrorNote, HowIWork, PageHeader } from '../components/ui.tsx';
import { usePoll } from '../hooks/usePoll.ts';
import { exampleReadingLine, exampleRestNotice } from '../lib/demo-notice.ts';
import { displayTitle, planLabel } from '../lib/labels.ts';
import { href } from '../lib/route.ts';

const STORY = [
  {
    batch: 'initial',
    title: 'Someone makes a plan',
    body: 'Noa writes that they will sign up for winter pottery when registration opens. That is a real plan, not a someday list.',
  },
  {
    batch: 'b01',
    title: 'A later note arrives',
    body: 'A journal entry says registration opened and they had the page open but did not click. Same thread, new evidence.',
  },
  {
    batch: 'later',
    title: 'I connect the two',
    body: 'I wait with you, mark when something is ready, and ask before treating an unverified note as done.',
  },
];

export function GuidePage() {
  const loadStatus = useMemo(() => () => fetchAgentStatus(), []);
  const loadIngest = useMemo(() => () => fetchIngestionStatus(), []);
  const loadIntentions = useMemo(() => () => fetchIntentions({ limit: 20 }), []);
  const loadProposals = useMemo(() => () => fetchProposals({ status: 'pending', limit: 10 }), []);
  const agent = usePoll(loadStatus, 4000);
  const ingest = usePoll(loadIngest, 4000);
  const intentions = usePoll(loadIntentions, 5000);
  const proposals = usePoll(loadProposals, 5000);
  const [busy, setBusy] = useState<'one' | 'rest' | null>(null);
  const [fail, setFail] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = () => {
    ingest.reload();
    intentions.reload();
    proposals.reload();
    agent.reload();
  };

  const deliver = async () => {
    setBusy('one');
    setFail(null);
    setNotice(null);
    try {
      const result = await deliverNextDemoBatch();
      setNotice(
        `Added ${result.summary.created} example notes (${result.batch}). These are sample notes, not a decision I made.`,
      );
      refresh();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'demo_complete') {
        setNotice('Every example note in this walkthrough is already here.');
      } else {
        setFail(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(null);
    }
  };

  const playRest = async () => {
    setBusy('rest');
    setFail(null);
    setNotice(null);
    let added = 0;
    let batches = 0;
    try {
      for (let i = 0; i < 12; i++) {
        try {
          const result = await deliverNextDemoBatch();
          added += result.summary.created;
          batches += 1;
          setNotice(`${result.progress.delivered} of ${result.progress.total} parts are in.`);
        } catch (err) {
          if (err instanceof ApiError && err.code === 'demo_complete') break;
          throw err;
        }
      }
      const reading = await fetchAgentStatus().catch(() => agent.data ?? null);
      setNotice(batches ? exampleRestNotice(added, reading) : 'Every example note in this walkthrough is already here.');
      refresh();
    } catch (err) {
      setFail(err instanceof Error ? err.message : String(err));
      refresh();
    } finally {
      setBusy(null);
    }
  };

  const demo = ingest.data?.demo;
  const nextHint = STORY.find((s) => s.batch === demo?.nextBatch) ?? STORY[STORY.length - 1];
  const plans = intentions.data?.items ?? [];
  const pending = proposals.data?.items ?? [];

  return (
    <div className="max-w-xl">
      <PageHeader
        kicker="Example"
        title="How I follow a plan"
        description="Same product, sample notes. Write on Home for your own. Here you can play Noa’s story in short pieces."
      />

      <details className="mb-7">
        <summary className="cursor-pointer le-support text-muted hover:text-ink">How I work</summary>
        <div className="mt-3">
          <HowIWork />
        </div>
      </details>

      {agent.data && <ExecutionBanner status={agent.data} />}

      <article className="le-find">
        <p className="le-kicker">Example story</p>
        <h2 className="le-title mt-3">{nextHint?.title ?? STORY[0]?.title}</h2>
        <p className="mt-3 le-body text-muted">{nextHint?.body ?? STORY[0]?.body}</p>
        <p className="mt-4 le-support text-muted">
          {demo ? `${demo.delivered} of ${demo.total} parts are in.` : 'Checking the example…'}
        </p>
        {demo && (
          <div className="mt-4">
            <ThreadProgress total={demo.total} done={demo.delivered} label="Example notes shown" />
          </div>
        )}
        <div className="mt-5 flex flex-wrap gap-2">
          <Button disabled={Boolean(busy) || !demo?.nextBatch} onClick={() => void deliver()}>
            {demo?.nextBatch ? 'Show the next notes' : 'Story is complete'}
          </Button>
          {demo?.nextBatch && (
            <Button tone="quiet" disabled={Boolean(busy)} onClick={() => void playRest()}>
              {busy === 'rest' ? 'Running the rest…' : 'Run remaining example'}
            </Button>
          )}
        </div>
        {busy === 'rest' && (
          <p className="mt-3 le-caption text-muted">No need to click again. Activity shows what actually changes.</p>
        )}
        {notice && <p className="mt-4 le-support text-mint">{notice}</p>}
        {fail && (
          <div className="mt-4">
            <ErrorNote message={fail} />
          </div>
        )}
      </article>

      {(plans.length > 0 || pending.length > 0) && (
        <section className="mt-8">
          <p className="le-kicker mb-3">From this session</p>
          {pending.length > 0 && (
            <p className="mb-3 le-support text-muted">{pending.length} need your OK on Home.</p>
          )}
          <ul className="space-y-3">
            {plans.slice(0, 6).map((item) => (
              <li key={item.id}>
                <a href={href({ name: 'intention', id: item.id })} className="le-panel le-row block px-5 py-4">
                  <p className="le-kicker">{planLabel(item.status)}</p>
                  <p className="mt-2 le-card">{displayTitle(item.title, 72)}</p>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="mt-8 le-support">
        <a className="le-link" href={href({ name: 'home' })}>
          Back to Home
        </a>
      </p>
    </div>
  );
}

function ExecutionBanner({ status }: { status: import('../api.ts').AgentStatus }) {
  return <p className="le-panel mb-8 px-5 py-4 le-support text-muted">{exampleReadingLine(status)}</p>;
}
