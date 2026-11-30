/** Outcome copy from a persisted run. Counts only recorded changes. */

export function outcomeFromRun(run: {
  status: string;
  changes: {
    transitions: Array<{ fromStatus: string | null; actor?: string }>;
    evidence: Array<unknown>;
    proposals: Array<unknown>;
  };
  toolEvents: Array<{ tool: string; status: string }>;
}): string {
  const mine = run.changes.transitions.filter((t) => t.actor === 'agent');
  const created = mine.filter((t) => !t.fromStatus).length;
  const updated = mine.filter((t) => Boolean(t.fromStatus)).length;
  const tasks = run.toolEvents.filter((e) => e.tool === 'create_followup_task' && e.status === 'succeeded').length;
  const asked = run.changes.proposals.length;
  const linked = run.changes.evidence.length;
  const parts: string[] = [];
  if (created) parts.push(created === 1 ? 'I opened 1 plan' : `I opened ${created} plans`);
  if (updated) parts.push(updated === 1 ? 'I updated 1 plan' : `I updated ${updated} plans`);
  if (!created && !updated && linked) parts.push(linked === 1 ? 'Linked 1 note' : `Linked ${linked} notes`);
  if (tasks) parts.push(tasks === 1 ? 'I added 1 follow-up' : `I added ${tasks} follow-ups`);
  if (asked) parts.push(asked === 1 ? 'Asked you to confirm 1 change' : `Asked you to confirm ${asked} changes`);
  if (parts.length) return `${parts.join(' · ')}.`;
  if (run.status === 'running') return 'Reading now. No plan change recorded yet.';
  return 'No plan change recorded.';
}

export function readableSummary(summary: string | null | undefined, fallback: string): string {
  if (!summary || /`|int_|rec_|unknown reliability|sourceRef/i.test(summary)) return fallback;
  return summary;
}
