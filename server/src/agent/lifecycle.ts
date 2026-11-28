import { compareInstants } from '../lib/time.ts';
import type {
  ConditionRelation,
  ConditionStatus,
  EvidenceRelation,
  IntentionStatus,
  SourceReliability,
} from './intention-states.ts';

/**
 * Which statuses each evidence relation may justify for an AGENT transition.
 * - `mentions` justifies nothing: a mere mention never overwrites a state.
 * - `condition_met` justifies `ready`, never `completed`.
 * - Only `completes` justifies `completed`.
 */
export const RELATION_TARGETS: Readonly<Record<EvidenceRelation, readonly IntentionStatus[]>> = {
  origin: ['active', 'waiting', 'unknown'],
  reaffirms: ['active', 'waiting'],
  completes: ['completed'],
  postpones: ['postponed'],
  supersedes: ['superseded'],
  withdraws: ['withdrawn'],
  contradicts: ['conflicted'],
  mentions: [],
  condition_met: ['ready'],
  condition_unmet: ['waiting'],
  condition_failed: ['unknown'],
};

export const CONDITION_RELATION_STATUS: Readonly<Record<ConditionRelation, ConditionStatus>> = {
  condition_met: 'met',
  condition_unmet: 'unmet',
  condition_failed: 'failed',
};

export type Verdict = { ok: true } | { ok: false; code: string; reason: string };
const ok: Verdict = { ok: true };
const no = (code: string, reason: string): Verdict => ({ ok: false, code, reason });

export function relationJustifies(relation: EvidenceRelation, target: IntentionStatus): Verdict {
  return RELATION_TARGETS[relation].includes(target)
    ? ok
    : no('relation_mismatch', `'${relation}' evidence cannot justify status '${target}'`);
}

/** Status/prerequisite consistency, applied to every actor. */
export function conditionsAllow(target: IntentionStatus, conditions: readonly ConditionStatus[]): Verdict {
  const unresolved = conditions.some((s) => s === 'unknown' || s === 'unmet');
  if (target === 'waiting' && !unresolved) {
    return no('conditions_mismatch', "'waiting' requires at least one unresolved condition");
  }
  if (target === 'ready' && (conditions.length === 0 || !conditions.every((s) => s === 'met'))) {
    return no('conditions_mismatch', "'ready' requires every condition to be met");
  }
  if (target === 'active' && unresolved) {
    return no('conditions_mismatch', "'active' is not allowed while conditions are unresolved; use 'waiting'");
  }
  return ok;
}

/** What established an intention's current state. */
export interface EvidenceBasis {
  occurredAt: string | null;
  reliability: SourceReliability | 'user';
}

const RELIABILITY_RANK: Record<EvidenceBasis['reliability'], number> = {
  unknown: 0,
  low: 1,
  medium: 2,
  high: 3,
  user: 4, // a user's explicit decision outranks any record on a tie
};

export type Chronology = 'newer' | 'older' | 'same' | 'unknown';

/** Compares actual instants across timezone offsets; missing or invalid times are 'unknown'. */
export function compareChronology(basis: EvidenceBasis, incoming: EvidenceBasis): Chronology {
  const order = compareInstants(incoming.occurredAt, basis.occurredAt);
  if (order === null) return 'unknown';
  return order > 0 ? 'newer' : order < 0 ? 'older' : 'same';
}

/**
 * May new evidence overwrite the state established by `basis`?
 * Newer evidence may; older evidence may not. When chronology is equal or
 * unknown, the incoming source must be at least as reliable. Evidence that is
 * not allowed to overwrite can still be recorded, or flag the intention
 * 'conflicted' via a `contradicts` link.
 */
export function mayOverwrite(basis: EvidenceBasis | null, incoming: EvidenceBasis): Verdict {
  if (!basis) return ok;
  const order = compareChronology(basis, incoming);
  if (order === 'newer') return ok;
  if (order === 'older') {
    return no('stale_evidence', 'evidence is older than the evidence that established the current state');
  }
  return RELIABILITY_RANK[incoming.reliability] >= RELIABILITY_RANK[basis.reliability]
    ? ok
    : no('less_reliable_evidence', 'evidence is less reliable than the evidence that established the current state');
}
