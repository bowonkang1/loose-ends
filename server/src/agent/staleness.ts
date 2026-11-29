import { parseInstant } from '../lib/time.ts';

export interface Staleness {
  /** null when the intention has no dated evidence. */
  stale: boolean | null;
  daysSinceEvidence: number | null;
  thresholdDays: number;
  reviewedAt: string;
}

const DAY_MS = 86_400_000;

/**
 * How long since an intention last had evidence. Informational only: being
 * stale is NOT evidence of completion or abandonment, never justifies a state
 * change, and never by itself justifies a reminder.
 */
export function assessStaleness(lastEvidenceAt: string | null, reviewAtMs: number, thresholdDays: number): Staleness {
  const last = parseInstant(lastEvidenceAt);
  const reviewedAt = new Date(reviewAtMs).toISOString();
  if (last === null) return { stale: null, daysSinceEvidence: null, thresholdDays, reviewedAt };
  const days = Math.max(0, Math.floor((reviewAtMs - last) / DAY_MS));
  return { stale: days >= thresholdDays, daysSinceEvidence: days, thresholdDays, reviewedAt };
}
