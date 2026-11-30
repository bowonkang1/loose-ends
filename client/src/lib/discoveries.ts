import type { IntentionDetail, ProposalRow, TaskRow } from '../api.ts';
import { displayTitle, planLabel } from './labels.ts';

export interface Discovery {
  at: string;
  changed: string;
  fromLabel: string;
  toLabel: string;
  headline: string;
  why: string | null;
  next: string | null;
  nextKind: 'wait' | 'do' | null;
  href: string;
  intentionId: string;
  byAgent: boolean;
}

export function planHeadline(
  detail: IntentionDetail | undefined,
  task: TaskRow | undefined,
): { primary: string; kind: 'wait' | 'do' | 'plan' } {
  const waitingOn = detail?.conditions.find((c) => c.status !== 'met');
  if (detail?.status === 'waiting' && waitingOn) {
    return { primary: waitingOn.description, kind: 'wait' };
  }
  if (task && (detail?.status === 'ready' || detail?.status === 'active')) {
    return { primary: task.title, kind: 'do' };
  }
  return { primary: displayTitle(detail?.title ?? 'Plan'), kind: 'plan' };
}

export function buildDiscoveries(
  details: IntentionDetail[],
  proposals: ProposalRow[],
  intentionHref: (id: string) => string,
  proposalHref: (id: string) => string,
): Discovery[] {
  const items: Discovery[] = [];
  for (const d of details) {
    const next = d.tasks.find((t) => t.status !== 'done' && t.status !== 'cancelled');
    const waitingOn = d.conditions.find((c) => c.status !== 'met');
    for (const tr of d.transitions) {
      if (!tr.fromStatus) continue;
      const ev = d.evidence.find((e) => e.id === tr.evidenceLinkId) ?? d.evidence.find((e) => e.createdAt === tr.createdAt);
      const why = ev?.excerpt ?? humanReason(tr.reason);
      let nextLine: string | null = null;
      let nextKind: Discovery['nextKind'] = null;
      if (tr.toStatus === 'waiting' && waitingOn) {
        nextLine = waitingOn.description;
        nextKind = 'wait';
      }
      if (tr.toStatus === 'ready' && next) {
        nextLine = next.title;
        nextKind = 'do';
      }
      items.push({
        at: tr.createdAt,
        changed: `${planLabel(tr.fromStatus)} → ${planLabel(tr.toStatus)}`,
        fromLabel: planLabel(tr.fromStatus),
        toLabel: planLabel(tr.toStatus),
        headline: nextLine ?? displayTitle(d.title),
        why,
        next: nextLine,
        nextKind,
        href: intentionHref(d.id),
        intentionId: d.id,
        byAgent: tr.actor === 'agent',
      });
    }
  }
  for (const p of proposals) {
    items.push({
      at: p.createdAt,
      changed: `Needs a decision: ${planLabel(p.toStatus).toLowerCase()}`,
      fromLabel: planLabel(p.fromStatus),
      toLabel: planLabel(p.toStatus),
      headline: `Mark as ${planLabel(p.toStatus).toLowerCase()}?`,
      why: p.excerpt,
      next: null,
      nextKind: null,
      href: proposalHref(p.id),
      intentionId: p.intentionId,
      byAgent: false,
    });
  }
  items.sort((a, b) => (a.at < b.at ? 1 : -1));
  return items.slice(0, 8);
}

/** Notes linked as mentions after the last status change — not treated as done. */
export function laterMentions(detail: IntentionDetail | undefined) {
  if (!detail) return [];
  const last = [...detail.transitions].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
  return detail.evidence.filter(
    (e) => e.relation === 'mentions' && (!last || e.createdAt >= last.createdAt),
  );
}

function humanReason(reason: string | null): string | null {
  if (!reason) return null;
  if (reason.includes('(') || reason.includes('_')) return null;
  return reason;
}
