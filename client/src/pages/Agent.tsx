import { useEffect, useMemo, useState } from 'react';
import {
  cancelAgent,
  emergencyStopAgent,
  fetchAgentRun,
  fetchAgentRuns,
  fetchAgentStatus,
  fetchIngestionStatus,
  pauseAgent,
  resumeAgent,
  type AgentEvent,
  type AgentRunDetail,
  type AgentStatus,
} from '../api.ts';
import { Button, ConfirmDialog, Crumb, EmptyState, ErrorNote, PageHeader, Wait } from '../components/ui.tsx';
import { useAgentStream } from '../hooks/useAgentStream.ts';
import { usePoll } from '../hooks/usePoll.ts';
import { formatDateTime, formatUsd } from '../lib/format.ts';
import { outcomeFromRun, readableSummary } from '../lib/run-outcome.ts';
import { humanize, planLabel, relationLabel, toolLabel } from '../lib/labels.ts';
import { href } from '../lib/route.ts';

export function AgentPage() {
  const loadStatus = useMemo(() => () => fetchAgentStatus(), []);
  const loadRuns = useMemo(() => () => fetchAgentRuns({ limit: 20 }), []);
  const loadIngest = useMemo(() => () => fetchIngestionStatus(), []);
  const { data: status, error, reload } = usePoll(loadStatus, 3000);
  const runs = usePoll(loadRuns, 5000);
  const ingest = usePoll(loadIngest, 8000);
  const streamOn = Boolean(status?.configured);
  const stream = useAgentStream(streamOn);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'stop' | 'resume-stop' | null>(null);
  const outcomes = useRunOutcomes(runs.data?.items ?? []);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    setActionError(null);
    try {
      await fn();
      reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const state = status?.state;
  const activeRunId = status && 'activeRunId' in status ? status.activeRunId : null;
  const canPause = state === 'running' || state === 'idle' || (state === 'not_configured' && status?.control.mode === 'active');
  const canResume = state === 'paused' || state === 'stopped' || state === 'blocked' || (state === 'not_configured' && status?.control.mode !== 'active');
  const canCancel = Boolean(activeRunId);
  const needsAck = state === 'stopped' || status?.control.mode === 'stopped';

  return (
    <div className="max-w-xl">
      <PageHeader
        kicker="Activity"
        title={status?.state === 'running' ? 'I’m reading a note' : status?.configured ? 'I’m listening' : 'Reading is off'}
        description="Pause or stop reading here. Your plans stay on Home."
      />

      <div className="mb-8 flex flex-wrap gap-2">
        <Button tone="quiet" disabled={!canPause || Boolean(busy)} onClick={() => run('pause', () => pauseAgent())}>
          Pause
        </Button>
        <Button
          tone={canResume ? 'accent' : 'quiet'}
          disabled={!canResume || Boolean(busy)}
          onClick={() => (needsAck ? setConfirm('resume-stop') : run('resume', () => resumeAgent()))}
        >
          Keep reading
        </Button>
        <Button tone="danger" disabled={Boolean(busy)} onClick={() => setConfirm('stop')}>
          Stop completely
        </Button>
      </div>

      {error && <ErrorNote message={error} />}
      {actionError && <ErrorNote message={actionError} />}

      <p className="le-support">
        <a className="le-link" href={href({ name: 'proposals', status: 'pending' })}>
          Needs your OK
        </a>
      </p>

      <section className="mt-10">
        <p className="le-kicker mb-3">Past readings</p>
        {runs.data && runs.data.items.length === 0 ? (
          <EmptyState title="Nothing read yet" body="New notes wake me when reading is on." />
        ) : (
          <ul className="space-y-3">
            {runs.data?.items.map((item) => (
              <li key={item.id}>
                <a href={href({ name: 'run', id: item.id })} className="le-panel le-row block px-5 py-4">
                  <p className="le-card text-ink">{outcomes[item.id] ?? readingHeadline(item.summary, item.startedAt)}</p>
                  <p className="mt-1.5 le-caption text-muted">
                    {item.providerMode === 'mock' ? 'Practice · ' : ''}
                    {runState(item)}
                    {item.costUsdEstimate != null ? ` · ${formatUsd(item.costUsdEstimate)}` : ''}
                    {' · '}
                    {formatDateTime(item.startedAt)}
                  </p>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      <details className="mt-10">
        <summary className="cursor-pointer le-support text-muted hover:text-ink">Reading log, extra pause, file drop</summary>
        <div className="mt-4">{status && <StatusStrip status={status} />}</div>
        <div className="mt-4">
          {canCancel && (
            <Button tone="quiet" disabled={Boolean(busy)} onClick={() => run('cancel', () => cancelAgent(activeRunId ?? undefined))}>
              Stop this note only
            </Button>
          )}
        </div>
        <section className="mt-8">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="le-section">What I’m doing</h2>
            {streamOn ? (
              <span className={`le-caption ${stream.connected ? 'text-mint' : 'text-muted'}`}>
                {stream.connected ? 'Connected' : 'Reconnecting'}
              </span>
            ) : (
              <span className="le-caption text-muted">Live updates need reading on</span>
            )}
          </div>
          {stream.error && !stream.connected && <p className="mb-3 le-caption text-muted">{stream.error}</p>}
          {stream.events.length === 0 ? (
            <p className="border-t border-line pt-4 le-support text-muted">
              Quiet unless I’m reading. Note text never appears here — only that something happened.
            </p>
          ) : (
            <ol className="max-h-[28rem] overflow-auto border-t border-line le-support">
              {stream.events
                .slice()
                .reverse()
                .map((event, i) => (
                  <EventLine key={event.seq ?? `${event.at}-${i}`} event={event} />
                ))}
            </ol>
          )}
        </section>

      <section className="mt-12 border-t border-line pt-8">
        <h2 className="le-section">Drop a file (optional)</h2>
        <p className="mt-2 le-support text-muted">
          You can drop a JSON file into a folder on this computer. That is not Gmail or a calendar. Files are never deleted.
        </p>
        {ingest.data?.inbox.watcher ? (
          <p className="mt-2 le-support text-muted">
            {ingest.data.inbox.watcher.enabled ? 'Watching a folder on this computer' : 'Folder watching is off'}
            {ingest.data.inbox.watcher.lastWatcherError ? ` · ${ingest.data.inbox.watcher.lastWatcherError}` : ''}
          </p>
        ) : (
          <p className="mt-2 le-support text-muted">{ingest.data ? 'Folder watching is not running in this session.' : 'Checking…'}</p>
        )}
        <p className="mt-1 le-support text-muted">
          Saved {ingest.data?.inbox.files.ingested ?? 0} · skipped {ingest.data?.inbox.files.rejected ?? 0}
        </p>
        {(ingest.data?.inbox.recentFiles.length ?? 0) > 0 && (
          <ul className="mt-4 border-t border-line le-support">
            {ingest.data?.inbox.recentFiles.map((file, i) => (
              <li key={`${file.file}-${i}`} className="flex flex-wrap justify-between gap-2 border-b border-line py-2.5">
                <span>
                  {file.file} · {humanize(file.status)}
                  {file.errorCode ? ` · ${file.errorCode}` : ''}
                </span>
                <span className="text-muted">{formatDateTime(file.processedAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      </details>

      <ConfirmDialog
        open={confirm === 'stop'}
        title="Emergency stop"
        body="I stop immediately. I will not read or change anything until you resume."
        confirmLabel="Stop now"
        danger
        onClose={() => setConfirm(null)}
        onConfirm={() => run('stop', () => emergencyStopAgent())}
      />
      <ConfirmDialog
        open={confirm === 'resume-stop'}
        title="Start reading again?"
        body="Reading was stopped. Confirm to let me continue."
        confirmLabel="Acknowledge and resume"
        onClose={() => setConfirm(null)}
        onConfirm={() => run('resume', () => resumeAgent(true))}
      />
    </div>
  );
}

function StatusStrip({ status }: { status: AgentStatus }) {
  const queue = status.queue;
  return (
    <section className="border-y border-line py-5">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="le-kicker">Right now</p>
          <p className="mt-1.5 le-card">
            {status.configured
              ? status.state === 'idle'
                ? 'I’m listening'
                : status.state === 'running'
                  ? 'I’m reading'
                  : humanize(status.state)
              : `Reading is off · ${humanize(status.control.mode)}`}
          </p>
          {status.configured && status.blockedReason && (
            <p className="mt-1 le-support text-amber">{humanize(status.blockedReason)}</p>
          )}
        </div>
        <dl className="grid grid-cols-2 gap-x-8 gap-y-2 le-support sm:grid-cols-4">
          <Stat label="Mode" value={humanize(status.control.mode)} />
          <Stat label="Waiting" value={String(queue.pending ?? 0)} />
          <Stat label="Reading" value={String(queue.processing ?? 0)} />
          {status.configured && <Stat label="How" value={status.providerMode === 'mock' ? 'Practice' : 'Live'} />}
        </dl>
      </div>
      {status.configured && status.providerMode === 'mock' && (
        <p className="mt-3 le-support text-amber">Practice mode: I mark notes read, but I do not interpret plans.</p>
      )}
      {status.configured && (
        <div className="mt-4 grid gap-2 border-t border-line pt-4 le-support text-muted sm:grid-cols-3">
          <p>
            Model <span className="text-ink">{status.model}</span>
          </p>
          <p>
            Run budget {formatUsd(status.limits.maxCostUsd)} · {status.limits.maxTokens.toLocaleString()} tokens
          </p>
          <p>
            Remaining {formatUsd(status.totalBudget.remainingUsd)} · spent {formatUsd(status.totalBudget.spentUsd)}
          </p>
        </div>
      )}
      {status.configured && status.activeRun && (
        <div className="mt-4 border-t border-line pt-4 le-support">
          <p className="font-medium tracking-[-0.01em]">This pass</p>
          <p className="mt-1 text-muted">
            {status.activeRun.currentRecordId ? 'Reading a note now' : 'Between notes'} · read {status.activeRun.counts.processed} ·
            could not read {status.activeRun.counts.failed}
          </p>
          <p className="mt-1 text-muted">
            {formatUsd(status.activeRun.usage.costUsd)} this pass
          </p>
        </div>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="le-caption text-muted">{label}</dt>
      <dd className="mt-0.5 font-medium tracking-[-0.01em]">{value}</dd>
    </div>
  );
}

function EventLine({ event }: { event: AgentEvent }) {
  return (
    <li className="border-b border-line/80 py-2">
      <p className="text-ink">{eventLabel(event.type)}</p>
      <p className="truncate le-caption text-muted">{eventDetail(event)}</p>
    </li>
  );
}

function noteReadLabel(summary: string | null): string {
  return readableSummary(summary, 'Open the note');
}

function runState(run: { status: string; outcome: string | null; stopReason: string | null }): string {
  if (run.stopReason === 'emergency_stop' || run.status === 'stopped') return 'Stopped';
  if (run.status === 'running') return 'Reading now';
  if (run.status === 'paused' || run.outcome === 'paused') return 'Paused';
  if (run.status === 'failed' || run.outcome === 'failed') return 'Could not finish';
  if (run.status === 'cancelled' || run.outcome === 'cancelled') return 'Cancelled';
  if (run.outcome === 'completed' || run.status === 'succeeded') return 'Finished';
  if (run.outcome) return humanize(run.outcome);
  return humanize(run.status);
}

function useRunOutcomes(items: Array<{ id: string; status: string; finishedAt: string | null }>) {
  const [lines, setLines] = useState<Record<string, string>>({});
  const signature = items.map((r) => `${r.id}\t${r.status}\t${r.finishedAt ?? ''}`).join('\n');
  useEffect(() => {
    let cancelled = false;
    const ids = signature
      .split('\n')
      .filter(Boolean)
      .map((row) => row.split('\t')[0] ?? '')
      .filter(Boolean)
      .slice(0, 8);
    void Promise.all(
      ids.map(async (id) => {
        try {
          const detail = await fetchAgentRun(id);
          return [id, outcomeFromRun(detail)] as const;
        } catch {
          return [id, ''] as const;
        }
      }),
    ).then((pairs) => {
      if (cancelled) return;
      const next: Record<string, string> = {};
      for (const [id, line] of pairs) if (line) next[id] = line;
      setLines(next);
    });
    return () => {
      cancelled = true;
    };
  }, [signature]);
  return lines;
}

function readingHeadline(summary: string | null, startedAt: string): string {
  if (!summary) return `Reading · ${formatDateTime(startedAt)}`;
  const m = summary.match(/^(\d+) processed, (\d+) failed/);
  if (m) {
    const n = Number(m[1]);
    const failed = Number(m[2]);
    if (failed) return `Could not finish reading (${failed} note${failed === 1 ? '' : 's'})`;
    if (n === 1) return 'Read 1 note';
    if (n > 1) return `Read ${n} notes`;
  }
  return summary;
}

function eventLabel(type: string): string {
  const map: Record<string, string> = {
    'run.started': 'Started reading',
    'run.finished': 'Finished reading',
    'record.claimed': 'Picked up a note',
    'record.finished': 'Finished a note',
    'tool.called': 'Looked something up',
    'tool.finished': 'Finished a lookup',
    'control.paused': 'Paused',
    'control.resumed': 'Resumed',
    'control.stopped': 'Stopped',
  };
  return map[type] ?? humanize(type);
}

function eventDetail(event: AgentEvent): string {
  const bits: string[] = [];
  if (typeof event.status === 'string') bits.push(humanize(event.status));
  if (typeof event.outcome === 'string') bits.push(humanize(event.outcome));
  if (typeof event.decision === 'string') bits.push(humanize(event.decision));
  return bits.join(' · ');
}

export function RunDetailPage({ id }: { id: string }) {
  const load = useMemo(() => () => fetchAgentRun(id), [id]);
  const { data, error } = usePoll(load, 4000);
  if (error) return <ErrorNote message={error} />;
  if (!data) return <Wait />;
  return <RunView run={data} />;
}

function RunView({ run }: { run: AgentRunDetail }) {
  return (
    <article className="max-w-xl">
      <Crumb href={href({ name: 'agent' })}>Activity</Crumb>
      <header className="le-find">
        <p className="le-kicker">{runState(run)}</p>
        <h1 className="le-title mt-3">{outcomeFromRun(run)}</h1>
        <p className="mt-3 le-support text-muted">
          {run.providerMode === 'mock' ? 'Practice · ' : ''}
          {run.costUsdEstimate != null ? `${formatUsd(run.costUsdEstimate)} · ` : ''}
          {formatDateTime(run.startedAt)}
        </p>
      </header>

      <section className="le-panel mt-5 px-5 py-5">
        <h2 className="le-kicker mb-4">What changed</h2>
        {run.changes.transitions.length + run.changes.evidence.length + run.changes.proposals.length === 0 ? (
          <p className="le-support text-muted">No plan change this pass.</p>
        ) : (
          <ul className="space-y-3 le-body">
            {run.changes.transitions.map((t) => (
              <li key={t.id}>
                Moved {planLabel(t.fromStatus)} → {planLabel(t.toStatus)}.{' '}
                <a className="le-link" href={href({ name: 'intention', id: t.intentionId })}>
                  Open the plan
                </a>
              </li>
            ))}
            {run.changes.evidence.map((e) => (
              <li key={e.id}>
                Linked a note as {relationLabel(e.relation)}.{' '}
                <a className="le-link" href={href({ name: 'record', id: e.recordId })}>
                  Open the note
                </a>
              </li>
            ))}
            {run.changes.proposals.map((p) => (
              <li key={p.id}>Asked to mark as {planLabel(p.toStatus).toLowerCase()}.</li>
            ))}
          </ul>
        )}
      </section>

      {run.records.length > 0 && (
        <ul className="mt-5 space-y-3">
          {run.records.map((rec) => (
            <li key={rec.recordId}>
              <a href={href({ name: 'record', id: rec.recordId })} className="le-panel le-row block px-5 py-4">
                <p className="le-card">{noteReadLabel(rec.summary)}</p>
              </a>
            </li>
          ))}
        </ul>
      )}

      {run.toolEvents.length > 0 && (
        <details className="mt-10">
          <summary className="cursor-pointer le-support text-muted hover:text-ink">Step by step</summary>
          <p className="mt-3 mb-4 le-caption text-muted">Internal steps. Any quoted note text stays on this machine.</p>
          <ul>
            {run.toolEvents.map((ev) => (
              <li key={`${ev.createdAt}-${ev.tool}`} className="border-b border-line py-2.5 le-support">
                <span className="font-medium">{toolLabel(ev.tool)}</span>
                <span className="text-muted"> · {humanize(ev.status)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}
