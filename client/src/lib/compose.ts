export const RECORD_KINDS = [
  { value: 'note', label: 'Note' },
  { value: 'email', label: 'Email' },
  { value: 'chat', label: 'Chat' },
  { value: 'calendar', label: 'Calendar' },
  { value: 'document', label: 'Document' },
] as const;

export type RecordKind = (typeof RECORD_KINDS)[number]['value'];

const pad = (n: number) => String(n).padStart(2, '0');

export function offsetFromDate(date: Date): string {
  const tz = -date.getTimezoneOffset();
  const sign = tz >= 0 ? '+' : '-';
  const hh = pad(Math.floor(Math.abs(tz) / 60));
  const mm = pad(Math.abs(tz) % 60);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
  return `${local}${sign}${hh}:${mm}`;
}

/** Value for `<input type="datetime-local">`. */
export function toDatetimeLocal(date: Date = new Date()): string {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export function fromDatetimeLocal(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return offsetFromDate(new Date());
  return offsetFromDate(date);
}

/** Adapter-safe locator. Must not use reserved prefixes such as `notes:` or `mail:`. */
export function autoSourceRef(kind: RecordKind, at: Date = new Date()): string {
  return `api:${kind}-${at.getTime()}`;
}
