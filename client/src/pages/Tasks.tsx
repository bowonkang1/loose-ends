import { useMemo } from 'react';
import { fetchTasks } from '../api.ts';
import { EmptyState, ErrorNote, PageHeader, StatusWord, TextFilter } from '../components/ui.tsx';
import { usePoll } from '../hooks/usePoll.ts';
import { formatDateTime } from '../lib/format.ts';
import { humanize, intentionTone } from '../lib/labels.ts';
import { href, navigate } from '../lib/route.ts';

const STATUSES = ['', 'proposed', 'pending', 'in_progress', 'done', 'cancelled'];

export function TasksPage({ status }: { status?: string }) {
  const load = useMemo(() => () => fetchTasks({ status, limit: 100 }), [status]);
  const { data, error } = usePoll(load, 6000);

  return (
    <div className="max-w-xl">
      <PageHeader
        kicker="Follow-ups"
        title="Next steps I can suggest"
        description="Small, local actions on a plan. I never send mail or take an irreversible step. A plan that is still waiting does not get a task yet."
      />
      <TextFilter
        value={status ?? ''}
        options={STATUSES.map((v) => ({ value: v, label: v ? taskLabel(v) : 'All' }))}
        onChange={(value) => navigate({ name: 'tasks', status: value || undefined })}
      />
      {error && (
        <div className="mt-6">
          <ErrorNote message={error} />
        </div>
      )}
      {data && data.items.length === 0 ? (
        <EmptyState
          title="No next steps yet"
          body="These appear when a wait is over, or when a note names a local action."
        />
      ) : (
        <ul className="mt-6 space-y-3">
          {data?.items.map((task) => (
            <li key={task.id} className="le-panel px-5 py-4">
              <div className="flex flex-wrap items-baseline justify-between gap-3">
                <a href={href({ name: 'intention', id: task.intentionId })} className="le-card text-ink hover:text-accent">
                  {task.title}
                </a>
                <StatusWord
                  tone={intentionTone(task.status === 'done' ? 'completed' : task.status === 'cancelled' ? 'withdrawn' : 'ready')}
                >
                  {taskLabel(task.status)}
                </StatusWord>
              </div>
              {task.detail && <p className="mt-1 le-support text-muted">{task.detail}</p>}
              <p className="mt-1.5 le-caption text-muted">
                {task.actionKind === 'local' ? 'On this device' : humanize(task.actionKind)}
                {task.requiresApproval ? ' · I will ask first' : ''} · {formatDateTime(task.updatedAt)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function taskLabel(status: string): string {
  if (status === 'proposed') return 'Suggested';
  if (status === 'pending') return 'Waiting';
  if (status === 'in_progress') return 'Doing';
  if (status === 'done') return 'Done';
  if (status === 'cancelled') return 'Dropped';
  return humanize(status);
}
