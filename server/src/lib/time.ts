/**
 * Strict ISO-8601 timestamps. `Date.parse` alone is too lenient for evidence
 * chronology: it rolls over impossible dates (Feb 30 → Mar 2), reads
 * offset-less times in the machine's local zone, and accepts free text such as
 * "March 1, 2026". Here a timestamp is valid only if it has an explicit offset
 * (`Z` or `±HH:MM`) and every field is in range; anything else is "unknown time".
 */
const ISO_WITH_OFFSET =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-](\d{2}):(\d{2}))$/;

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** Epoch milliseconds for a valid timestamp, or null if it is missing or invalid. */
export function parseInstant(value: string | null | undefined): number | null {
  const m = value ? ISO_WITH_OFFSET.exec(value) : null;
  if (!m) return null;
  const [year, month, day, hour, minute, second = 0] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number) as number[];
  const offsetH = m[9] ? Number(m[9]) : 0;
  const offsetM = m[10] ? Number(m[10]) : 0;
  if (
    month! < 1 || month! > 12 || day! < 1 || day! > daysInMonth(year!, month!) ||
    hour! > 23 || minute! > 59 || second > 59 || offsetH > 23 || offsetM > 59
  ) {
    return null;
  }
  const millis = m[7] ? Number(m[7].slice(0, 3).padEnd(3, '0')) : 0;
  const sign = m[8]!.startsWith('-') ? -1 : 1;
  const offsetMs = m[8] === 'Z' ? 0 : sign * (offsetH * 60 + offsetM) * 60_000;
  return Date.UTC(year!, month! - 1, day!, hour!, minute!, second, millis) - offsetMs;
}

/** Normalize a valid timestamp to UTC (`…Z`); null if missing or invalid. */
export function toUtcIso(value: string | null | undefined): string | null {
  const t = parseInstant(value);
  return t === null ? null : new Date(t).toISOString();
}

/** Chronological comparison: negative/0/positive, or null if either side is unknown. */
export function compareInstants(a: string | null | undefined, b: string | null | undefined): number | null {
  const ta = parseInstant(a);
  const tb = parseInstant(b);
  return ta === null || tb === null ? null : Math.sign(ta - tb);
}

/** The chronologically latest valid timestamp, normalized to UTC; invalid ones are ignored. */
export function latestUtc(values: readonly (string | null | undefined)[]): string | null {
  let best: number | null = null;
  for (const v of values) {
    const t = parseInstant(v);
    if (t !== null && (best === null || t > best)) best = t;
  }
  return best === null ? null : new Date(best).toISOString();
}
