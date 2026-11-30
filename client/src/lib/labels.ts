import type { IntentionStatus } from '../api.ts';

export type Tone = 'accent' | 'mint' | 'lavender' | 'amber' | 'muted' | 'danger';

export const INTENTION_STATUSES: IntentionStatus[] = [
  'active',
  'waiting',
  'ready',
  'completed',
  'postponed',
  'superseded',
  'withdrawn',
  'unknown',
  'conflicted',
];

export function intentionTone(status: string): Tone {
  switch (status) {
    case 'active':
    case 'completed':
      return 'mint';
    case 'waiting':
    case 'superseded':
      return 'lavender';
    case 'ready':
      return 'accent';
    case 'postponed':
    case 'conflicted':
      return 'amber';
    default:
      return 'muted';
  }
}

export function relationTone(relation: string): Tone {
  switch (relation) {
    case 'origin':
    case 'supersedes':
      return 'lavender';
    case 'reaffirms':
    case 'completes':
    case 'condition_met':
      return 'mint';
    case 'postpones':
    case 'contradicts':
    case 'condition_failed':
      return 'amber';
    case 'condition_unmet':
      return 'lavender';
    default:
      return 'muted';
  }
}

export function conditionTone(status: string): Tone {
  if (status === 'met') return 'mint';
  if (status === 'failed') return 'amber';
  if (status === 'unmet') return 'lavender';
  return 'muted';
}

export function humanize(value: string | null | undefined): string {
  if (!value) return '—';
  if (/[.\d]/.test(value) && !value.includes('_')) return value;
  return value.replace(/_/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/** Short, user-facing names for plan states. Does not imply lateness. */
export function planLabel(status: string | null | undefined): string {
  if (!status) return 'Started';
  switch (status) {
    case 'ready':
      return 'Ready now';
    case 'waiting':
      return 'Still waiting';
    case 'active':
      return 'Underway';
    case 'postponed':
      return 'Set aside';
    case 'superseded':
      return 'Replaced';
    case 'withdrawn':
      return 'Let go';
    case 'conflicted':
      return 'Mixed signals';
    case 'completed':
      return 'Done';
    case 'unknown':
      return 'Not enough to say';
    default:
      return humanize(status);
  }
}

export const CHANGED_STATUSES = ['postponed', 'superseded', 'withdrawn', 'conflicted'] as const;

export const PLAN_GROUPS = [
  { id: 'open', label: 'Open', statuses: ['ready', 'waiting', 'active'] },
  { id: 'done', label: 'Done', statuses: ['completed'] },
  { id: 'changed', label: 'Changed', statuses: ['postponed', 'superseded', 'withdrawn', 'conflicted'] },
] as const;

export function groupForStatus(status: string): string {
  for (const g of PLAN_GROUPS) {
    if ((g.statuses as readonly string[]).includes(status)) return g.id;
  }
  return 'open';
}

export function statusesForFilter(filter?: string): string[] | null {
  if (!filter) return null;
  const group = PLAN_GROUPS.find((g) => g.id === filter);
  if (group) return [...group.statuses];
  return [filter];
}

/** Home/list display only. Stored title is unchanged. */
export function displayTitle(title: string, max = 56): string {
  if (title.length <= max) return title;
  const cut = title.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > 20 ? cut.slice(0, sp) : cut).trim()}…`;
}

export function reliabilityLabel(value: string | null | undefined): string {
  if (!value) return '—';
  if (value === 'unknown') return 'Unverified — you typed it';
  if (value === 'inferred') return 'Inferred from a note';
  if (value === 'verified') return 'Verified source';
  return humanize(value);
}

export function toolLabel(tool: string): string {
  const map: Record<string, string> = {
    propose_change: 'Asked for your OK',
    update_intention: 'Updated a plan',
    create_intention: 'Started a plan',
    add_evidence: 'Linked a note',
    create_task: 'Suggested a next step',
    list_intentions: 'Looked at your plans',
    search_intentions: 'Looked at your plans',
    get_intention: 'Opened a plan',
    search_records: 'Searched notes',
    submit_coverage: 'Recorded how sure I was',
  };
  return map[tool] ?? humanize(tool);
}

export function relationLabel(relation: string): string {
  switch (relation) {
    case 'origin':
      return 'Started here';
    case 'condition_met':
      return 'Condition met';
    case 'condition_unmet':
      return 'Still waiting';
    case 'condition_failed':
      return 'Condition failed';
    case 'completes':
      return 'Marked done';
    case 'reaffirms':
      return 'Still on';
    case 'mentions':
      return 'Noted, not closed';
    case 'withdraws':
      return 'Let go';
    case 'postpones':
      return 'Set aside';
    case 'supersedes':
      return 'Replaced';
    case 'contradicts':
      return 'Conflicts';
    default:
      return humanize(relation);
  }
}

export const TONE_TEXT: Record<Tone, string> = {
  accent: 'text-accent',
  mint: 'text-mint',
  lavender: 'text-lavender',
  amber: 'text-amber',
  muted: 'text-muted',
  danger: 'text-danger',
};

export const TONE_BAR: Record<Tone, string> = {
  accent: 'bg-accent',
  mint: 'bg-mint',
  lavender: 'bg-lavender',
  amber: 'bg-amber',
  muted: 'bg-muted',
  danger: 'bg-danger',
};
