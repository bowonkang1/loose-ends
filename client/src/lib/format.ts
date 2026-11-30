const dt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const d = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return dt.format(date);
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return d.format(date);
}

export function formatUsd(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined) return '—';
  return `$${n.toFixed(digits)}`;
}

export function formatCount(n: number | null | undefined): string {
  if (n === null || n === undefined) return '0';
  return n.toLocaleString();
}

export function shortId(id: string): string {
  const i = id.indexOf('_');
  const rest = i >= 0 ? id.slice(i + 1) : id;
  return rest.length > 8 ? `${id.slice(0, i + 5)}…` : id;
}
