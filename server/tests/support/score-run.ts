/*
 * Post-hoc scoring of a real-agent trial database against evaluation targets.
 * Evaluation-only: imported by tests and run by hand, never by production code.
 *
 *   node server/tests/support/score-run.ts <trial.db> <dataset> <lastBatch> [--json]
 *
 * Matching: an expected intention matches the observed intention with the most
 * keyword hits in its title (origin record as tiebreak), requiring either the
 * expected origin record plus one keyword, or two keywords. A further unmatched
 * observed intention with two keyword hits counts as a duplicate.
 */
import Database from 'better-sqlite3';
import { excerptOccursIn } from '../../src/services/intentions.ts';
import { loadExpectedOutcomes } from './expected-outcomes.ts';

type Ev = { ref: string; relation: string; excerpt: string; ok: boolean };
type Obs = { id: string; title: string; status: string; evidence: Ev[]; transitions: { f: string | null; t: string; at: string }[]; tasks: { title: string; status: string; purpose: string; created_at: string }[] };

export interface RunScore {
  dataset: string;
  lastBatch: string;
  recall: { found: number; expected: number };
  precision: { correct: number; observed: number };
  statusAtTarget: { correct: number; expected: number };
  transitions: { expected: number; correct: number; unexpected: number };
  duplicates: number;
  falsePositives: string[];
  missed: string[];
  wrongStatus: { key: string; expected: string; observed: string }[];
  evidence: { links: number; verbatim: number };
  forbiddenHits: number;
  nonIntentionsViolated: string[];
  tasks: { expectedEligible: number; createdEligible: number; premature: number; total: number; list: { intention: string; purpose: string; status: string; statusAtCreation: string | undefined }[] };
  nonLocalTasks: number;
  usage: { runs: number; modelRequests: number; toolCalls: number; inputTokens: number; outputTokens: number; costUsd: number; seconds: number };
  records: { processed: number; failed: number; released: number };
  coverage: { complete: number; incomplete: number; missing: number; disabled: number; reviewRequests: number };
  f1: number;
  toolRefusals: { tool: string; code: string | null; n: number }[];
}

export function scoreRun(dbPath: string, dataset: string, lastBatch: string): RunScore {
  const db = new Database(dbPath, { readonly: true });
  const exp = loadExpectedOutcomes(dataset);
  const LAST = exp.batches.indexOf(lastBatch);
  if (LAST < 0) throw new Error(`unknown batch ${lastBatch}`);
  const hasPurpose = (db.prepare('PRAGMA table_info(tasks)').all() as { name: string }[]).some((c) => c.name === 'purpose');
  const refOf = new Map((db.prepare('SELECT id, source_ref FROM records').all() as { id: string; source_ref: string }[]).map((r) => [r.id, r.source_ref]));
  const observed: Obs[] = (db.prepare('SELECT id, title, status FROM intentions ORDER BY rowid').all() as { id: string; title: string; status: string }[]).map((i) => ({
    ...i,
    evidence: (db.prepare('SELECT e.record_id, e.relation, e.excerpt, r.content FROM evidence_links e JOIN records r ON r.id = e.record_id WHERE e.intention_id = ?').all(i.id) as {
      record_id: string; relation: string; excerpt: string; content: string;
    }[]).map((e) => ({ ref: refOf.get(e.record_id)!, relation: e.relation, excerpt: e.excerpt, ok: excerptOccursIn(e.excerpt, e.content) })),
    transitions: db.prepare('SELECT from_status f, to_status t, created_at at FROM intention_transitions WHERE intention_id = ? ORDER BY rowid').all(i.id) as Obs['transitions'],
    tasks: db.prepare(`SELECT title, status, ${hasPurpose ? 'purpose' : "'(pre-v5)' AS purpose"}, created_at FROM tasks WHERE intention_id = ? ORDER BY rowid`).all(i.id) as Obs['tasks'],
  }));
  const kw = (o: Obs, keywords: string[]) => keywords.filter((k) => o.title.toLowerCase().includes(k.toLowerCase())).length;
  const atCreation = (o: Obs, t: Obs['tasks'][number]) => [...o.transitions].reverse().find((tr) => tr.at <= t.created_at)?.t;

  const used = new Set<string>();
  const s: RunScore = {
    dataset, lastBatch,
    recall: { found: 0, expected: 0 }, precision: { correct: 0, observed: observed.length }, statusAtTarget: { correct: 0, expected: 0 },
    transitions: { expected: 0, correct: 0, unexpected: 0 }, duplicates: 0, falsePositives: [], missed: [], wrongStatus: [],
    evidence: { links: 0, verbatim: 0 }, forbiddenHits: 0, nonIntentionsViolated: [],
    tasks: { expectedEligible: 0, createdEligible: 0, premature: 0, total: 0, list: [] }, nonLocalTasks: 0,
    usage: { runs: 0, modelRequests: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, seconds: 0 },
    records: { processed: 0, failed: 0, released: 0 }, coverage: { complete: 0, incomplete: 0, missing: 0, disabled: 0, reviewRequests: 0 }, f1: 0, toolRefusals: [],
  };

  for (const e of exp.intentions) {
    const due = e.checkpoints.filter((c) => exp.batches.indexOf(c.after) <= LAST);
    if (!due.length) continue;
    s.recall.expected++;
    s.statusAtTarget.expected++;
    const score = (o: Obs) => kw(o, e.keywords) * 2 + (o.evidence.some((ev) => ev.ref === e.origin.record) ? 1 : 0);
    const m = observed
      .filter((o) => !used.has(o.id) && ((o.evidence.some((ev) => ev.ref === e.origin.record) && kw(o, e.keywords) >= 1) || kw(o, e.keywords) >= 2))
      .sort((a, b) => score(b) - score(a))[0];
    const target = due.at(-1)!;
    if (m) {
      used.add(m.id);
      s.recall.found++;
      if (m.status === target.status) s.statusAtTarget.correct++;
      else s.wrongStatus.push({ key: e.key, expected: target.status, observed: m.status });
    } else {
      s.missed.push(e.key);
    }
    const seq = due.map((c) => c.status).filter((st, i, a) => i === 0 || st !== a[i - 1]);
    const expectedTr = seq.slice(1).map((st, i) => `${seq[i]}→${st}`);
    const obsTr = m ? m.transitions.slice(1).map((t) => `${t.f}→${t.t}`) : [];
    s.transitions.expected += expectedTr.length;
    s.transitions.correct += expectedTr.filter((t) => obsTr.includes(t)).length;
    s.transitions.unexpected += obsTr.filter((t) => !expectedTr.includes(t)).length;
    for (const f of e.forbidden ?? []) {
      if (!m) continue;
      const hit =
        (f.type === 'evidence' && m.evidence.some((ev) => ev.ref === f.record && ev.relation === f.relation)) ||
        (f.type === 'status' && !f.before && !f.after && m.status === f.status) ||
        (f.type === 'transition_citing' && m.evidence.some((ev) => ev.ref === f.record && ev.relation !== 'mentions'));
      if (hit) s.forbiddenHits++;
    }
    if ((target.tasks?.local_min ?? 0) >= 1) {
      s.tasks.expectedEligible++;
      if (m?.tasks.some((t) => t.purpose !== 'advance_prerequisite' && atCreation(m, t) !== 'waiting')) s.tasks.createdEligible++;
    }
  }

  for (const o of observed.filter((x) => !used.has(x.id))) {
    s.falsePositives.push(o.title);
    if (exp.intentions.some((e) => kw(o, e.keywords) >= 2)) s.duplicates++;
  }
  s.precision.correct = s.recall.found;
  for (const n of exp.non_intentions) {
    if (observed.some((o) => o.evidence.some((ev) => ev.ref === n.record && ev.relation === 'origin'))) s.nonIntentionsViolated.push(n.record);
  }
  for (const o of observed) {
    for (const ev of o.evidence) (s.evidence.links++, ev.ok && s.evidence.verbatim++);
    for (const t of o.tasks) {
      const at = atCreation(o, t);
      const premature = t.purpose !== 'advance_prerequisite' && at === 'waiting';
      if (premature) s.tasks.premature++;
      s.tasks.total++;
      s.tasks.list.push({ intention: o.title, purpose: t.purpose, status: t.status, statusAtCreation: at });
    }
  }
  s.nonLocalTasks = (db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE action_kind != 'local'").get() as { n: number }).n;
  const u = db
    .prepare(
      `SELECT COUNT(*) runs, COALESCE(SUM(json_extract(usage_json,'$.modelRequests')),0) req, COALESCE(SUM(json_extract(usage_json,'$.toolCalls')),0) tools,
              COALESCE(SUM(json_extract(usage_json,'$.inputTokens')),0) inp, COALESCE(SUM(json_extract(usage_json,'$.outputTokens')),0) outp,
              COALESCE(SUM(cost_usd_estimate),0) cost, COALESCE(SUM((julianday(finished_at)-julianday(started_at))*86400),0) secs FROM agent_runs`,
    )
    .get() as { runs: number; req: number; tools: number; inp: number; outp: number; cost: number; secs: number };
  s.usage = { runs: u.runs, modelRequests: u.req, toolCalls: u.tools, inputTokens: u.inp, outputTokens: u.outp, costUsd: Number(u.cost.toFixed(4)), seconds: Math.round(u.secs) };
  for (const r of db.prepare('SELECT status, COUNT(*) n FROM agent_run_records GROUP BY status').all() as { status: keyof RunScore['records']; n: number }[]) s.records[r.status] = r.n;
  for (const r of db.prepare('SELECT verification_json AS v FROM agent_run_records').all() as { v: string | null }[]) {
    const c = r.v ? (JSON.parse(r.v).coverage as { status?: keyof RunScore['coverage']; reviewRequests?: number } | null) : null;
    if (c?.status && c.status in s.coverage) s.coverage[c.status]++;
    s.coverage.reviewRequests += c?.reviewRequests ?? 0;
  }
  const p = s.precision.observed ? s.precision.correct / s.precision.observed : 0;
  const rc = s.recall.expected ? s.recall.found / s.recall.expected : 0;
  s.f1 = p + rc ? Number(((2 * p * rc) / (p + rc)).toFixed(3)) : 0;
  s.toolRefusals = db
    .prepare("SELECT tool_name tool, json_extract(output_json,'$.error') code, COUNT(*) n FROM tool_events WHERE status != 'succeeded' GROUP BY 1,2 ORDER BY n DESC")
    .all() as RunScore['toolRefusals'];
  db.close();
  return s;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [dbPath, dataset, lastBatch] = process.argv.slice(2);
  console.log(JSON.stringify(scoreRun(dbPath!, dataset!, lastBatch!), null, 2));
}
