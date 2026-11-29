import type { Db } from '../db/connection.ts';
import type { StoredRecord } from '../services/record-reader.ts';
import type { OwnerIdentity } from './prompt.ts';

/*
 * Automatic context retrieval (Phase 5.1). Before the model sees a record, a
 * bounded set of existing intentions that MIGHT relate to it is retrieved by
 * deterministic overlap: shared words (title, description, conditions,
 * previous evidence excerpts), the same conversation thread or email subject,
 * and the same people. No embeddings and no model.
 *
 * Candidates are suggestions, never matches: nothing is linked, merged or
 * changed because of them. The model must still investigate, and can search
 * beyond them. Titles and excerpts derive from untrusted records.
 */

export interface ContextCandidate {
  id: string;
  title: string;
  status: string;
  conditions: { id: string; description: string; status: string }[];
  last_evidence_at: string | null;
  /** Why it was retrieved (signals only, no conclusions). */
  signals: string[];
  score: number;
  already_linked_to_this_record: boolean;
  recent_evidence: { recordId: string; relation: string; untrusted_excerpt: string }[];
}

export interface RetrievalOptions {
  limit?: number;
  maxChars?: number;
  owner?: OwnerIdentity | null;
}

export interface RetrievalResult {
  candidates: ContextCandidate[];
  considered: number;
  chars: number;
}

export const CONTEXT_LIMITS = { limit: 6, maxChars: 4_000, excerptChars: 160, evidencePerCandidate: 2, minScore: 3, scanIntentions: 500 } as const;

const CLOSED = new Set(['completed', 'withdrawn', 'superseded']);

// Generic function words only; no dataset-specific terms.
const STOPWORDS = new Set(
  ('the and for you your with this that have has had will would could should can are was were been being not but just from into about ' +
    'what when where which who whom why how they them their there then than also some more most very really only over under after before ' +
    'our ours out off all any each few other such own same too yes yet its it’s it\'s i’m i\'m i’ll i\'ll let get got one two may might must ' +
    'shall here now hey dear best regards thanks thank please sure okay lol').split(/\s+/),
);

export function contentWords(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !STOPWORDS.has(w)));
}

/** Thread key: chat thread (sourceRef without the last segment) or a normalized email subject. */
export function threadKey(r: { sourceType: string; sourceRef: string; title: string | null }): string | null {
  if (r.sourceType === 'chat') {
    const i = r.sourceRef.lastIndexOf('/');
    return i > 0 ? `chat:${r.sourceRef.slice(0, i)}` : null;
  }
  if (r.sourceType === 'email' && r.title) {
    const subject = r.title.toLowerCase().replace(/^\s*((re|fwd?|aw)\s*:\s*)+/g, '').replace(/\s+/g, ' ').trim();
    return subject.length >= 4 ? `email:${subject}` : null;
  }
  return null;
}

/** People named in a record's author and (untrusted) headers, normalized; the owner is excluded. */
export function recordPeople(r: { author: string | null; untrusted: { metadata: Record<string, unknown> } }, owner?: OwnerIdentity | null): Set<string> {
  const headers = (r.untrusted.metadata?.headers ?? {}) as Record<string, unknown>;
  const raw: string[] = [r.author ?? ''];
  for (const key of ['from', 'to', 'cc', 'participants']) {
    const v = headers[key];
    if (typeof v === 'string') raw.push(v);
    else if (Array.isArray(v)) raw.push(...v.filter((x): x is string => typeof x === 'string'));
  }
  const ownerKeys = new Set([owner?.name?.toLowerCase().trim(), owner?.email?.toLowerCase().trim()].filter(Boolean));
  const out = new Set<string>();
  for (const entry of raw) {
    const email = /<([^>]+)>/.exec(entry)?.[1] ?? (/^\S+@\S+$/.test(entry.trim()) ? entry.trim() : null);
    const name = entry.replace(/<[^>]*>/g, '').replace(/["']/g, '').trim().toLowerCase();
    for (const key of [email?.toLowerCase(), name.length >= 3 ? name : null]) {
      if (key && !ownerKeys.has(key)) out.add(key);
    }
  }
  return out;
}

type Row = { id: string; title: string; description: string | null; status: string; last_evidence_at: string | null };
type EvidenceRow = { record_id: string; relation: string; excerpt: string; source_type: string; source_ref: string; title: string | null; author: string | null; metadata_json: string | null };

/** Retrieve a bounded list of existing intentions that may relate to `record`. */
export function retrieveCandidates(db: Db, record: StoredRecord, opts: RetrievalOptions = {}): RetrievalResult {
  const limit = opts.limit ?? CONTEXT_LIMITS.limit;
  const maxChars = opts.maxChars ?? CONTEXT_LIMITS.maxChars;
  if (limit <= 0) return { candidates: [], considered: 0, chars: 0 };

  const words = contentWords(`${record.title ?? ''} ${record.content.slice(0, 8_000)}`);
  const thread = threadKey(record);
  const people = recordPeople(record, opts.owner);
  const rows = db
    .prepare('SELECT id, title, description, status, last_evidence_at FROM intentions ORDER BY rowid DESC LIMIT ?')
    .all(CONTEXT_LIMITS.scanIntentions) as Row[];
  const conditionsOf = db.prepare('SELECT id, description, status FROM intention_conditions WHERE intention_id = ? ORDER BY rowid');
  const evidenceOf = db.prepare(
    `SELECT e.record_id, e.relation, e.excerpt, r.source_type, r.source_ref, r.title, r.author, r.metadata_json
     FROM evidence_links e JOIN records r ON r.id = e.record_id WHERE e.intention_id = ? ORDER BY e.rowid DESC LIMIT 8`,
  );

  const scored: ContextCandidate[] = [];
  for (const row of rows) {
    const conditions = conditionsOf.all(row.id) as ContextCandidate['conditions'];
    const evidence = evidenceOf.all(row.id) as EvidenceRow[];
    const signals: string[] = [];
    let score = 0;

    const own = contentWords(`${row.title} ${row.description ?? ''}`);
    const ownShared = [...own].filter((w) => words.has(w));
    score += 2 * ownShared.length;
    const conditionWords = contentWords(conditions.map((c) => c.description).join(' '));
    const conditionShared = [...conditionWords].filter((w) => words.has(w) && !own.has(w));
    // An open prerequisite that the record talks about is exactly what tends to be missed.
    const openCondition = conditions.some((c) => c.status === 'unknown' || c.status === 'unmet');
    score += (openCondition ? 3 : 2) * conditionShared.length;
    const evidenceWords = contentWords(evidence.map((e) => e.excerpt).join(' '));
    const evidenceShared = [...evidenceWords].filter((w) => words.has(w) && !own.has(w) && !conditionWords.has(w));
    score += Math.min(evidenceShared.length, 4);
    const shared = [...ownShared, ...conditionShared, ...evidenceShared];
    if (shared.length) signals.push(`shared_words:${shared.slice(0, 8).join(',')}`);
    if (conditionShared.length && openCondition) signals.push('open_condition_overlap');

    const evidenceRecords = evidence.filter((e) => e.record_id !== record.id);
    if (thread && evidenceRecords.some((e) => threadKey({ sourceType: e.source_type, sourceRef: e.source_ref, title: e.title }) === thread)) {
      score += 3;
      signals.push('same_thread');
    }
    if (people.size) {
      const theirs = new Set<string>();
      for (const e of evidenceRecords) {
        let metadata: Record<string, unknown> = {};
        try {
          metadata = e.metadata_json ? (JSON.parse(e.metadata_json) as Record<string, unknown>) : {};
        } catch {
          // malformed metadata is ignored
        }
        for (const p of recordPeople({ author: e.author, untrusted: { metadata } }, opts.owner)) theirs.add(p);
      }
      const common = [...people].filter((p) => theirs.has(p));
      if (common.length) {
        score += 2;
        signals.push('same_people');
      }
    }
    const linked = evidence.some((e) => e.record_id === record.id);
    if (linked) signals.push('already_linked');
    // Closed intentions are shown only on stronger overlap (e.g. a renewal or a contradiction).
    const threshold = CLOSED.has(row.status) ? CONTEXT_LIMITS.minScore + 2 : CONTEXT_LIMITS.minScore;
    if (!linked && score < threshold) continue;
    if (row.status === 'waiting') signals.push('waiting_on_prerequisite');
    if (CLOSED.has(row.status)) signals.push('closed');

    scored.push({
      id: row.id,
      title: row.title.slice(0, 200),
      status: row.status,
      conditions: conditions.map((c) => ({ ...c, description: c.description.slice(0, 200) })),
      last_evidence_at: row.last_evidence_at,
      signals,
      score,
      already_linked_to_this_record: linked,
      recent_evidence: evidence.slice(0, CONTEXT_LIMITS.evidencePerCandidate).map((e) => ({
        recordId: e.record_id,
        relation: e.relation,
        untrusted_excerpt: e.excerpt.slice(0, CONTEXT_LIMITS.excerptChars),
      })),
    });
  }

  scored.sort((a, b) => b.score - a.score || (a.status === 'waiting' ? -1 : 0) - (b.status === 'waiting' ? -1 : 0));
  const candidates: ContextCandidate[] = [];
  let chars = 2; // []
  for (const c of scored) {
    if (candidates.length >= limit) break;
    const size = JSON.stringify(c).length + 1;
    if (chars + size > maxChars) break;
    candidates.push(c);
    chars += size;
  }
  return { candidates, considered: rows.length, chars };
}
