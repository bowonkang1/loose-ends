import type { EvidenceRelation } from './intention-states.ts';
import type { Verdict } from './lifecycle.ts';
import type { StoredRecord } from '../services/record-reader.ts';

/*
 * Generic trust rules for agent-cited evidence, enforced in code (not only in
 * the prompt). They depend only on adapter-asserted provenance and reliability,
 * never on record content or on any particular dataset.
 */

const LOW_RELIABILITY_RELATIONS: readonly EvidenceRelation[] = ['mentions', 'contradicts'];
/** Relations that close an intention for good; they need a high- or medium-reliability source. */
const CONSEQUENTIAL_RELATIONS: readonly EvidenceRelation[] = ['completes', 'withdraws', 'supersedes'];
const DRAFT_RELATIONS: readonly EvidenceRelation[] = ['mentions', 'reaffirms'];
/** Records the connector attributes to someone other than the owner. */
const NOT_OWNER_AUTHORED = ['contact', 'organization'];

const no = (code: string, reason: string): Verdict => ({ ok: false, code, reason });

/** May this record be cited with this relation? */
export function evidenceAllowed(record: StoredRecord, relation: EvidenceRelation): Verdict {
  // Unverified third-party senders can raise doubt, but cannot resolve anything.
  if (record.reliability === 'low' && !LOW_RELIABILITY_RELATIONS.includes(relation)) {
    return no('low_reliability_source', `a low-reliability record can only be cited as mentions or contradicts, not ${relation}`);
  }
  // Unverified records (e.g. inbox or API input) can inform, but not close, an intention.
  if (record.reliability === 'unknown' && CONSEQUENTIAL_RELATIONS.includes(relation)) {
    return no('insufficient_reliability', `an unknown-reliability record cannot be cited as ${relation}`);
  }
  // A saved draft was never sent: it can show what the owner intends, but not that anything
  // happened (or did not happen), so it can neither complete nor contradict an intention.
  if (record.trusted.provenance?.folder === 'drafts' && !DRAFT_RELATIONS.includes(relation)) {
    return no('draft_not_sent', `a draft was never sent and can only be cited as mentions or reaffirms, not ${relation}`);
  }
  return { ok: true };
}

/** May an intention originate from this record? */
export function originAllowed(record: StoredRecord): Verdict {
  if (record.reliability === 'low') return no('low_reliability_source', 'intentions cannot originate from a low-reliability record');
  // Only the owner's own words create an owner intention: a request from someone else becomes one
  // when the owner accepts it, and the acceptance is the origin (link the request as mentions).
  const author = record.trusted.provenance?.author_class;
  if (typeof author === 'string' && NOT_OWNER_AUTHORED.includes(author)) {
    return no('not_owner_authored', `intentions originate from the owner's own words, not a record by a ${author}; create it from the owner's acceptance`);
  }
  return { ok: true };
}
