/** Body text with a repeated title removed. Returns '' when the note is only the title. */

export function noteBody(content: string, title: string | null): string {
  const text = content.trim();
  const heading = (title ?? '').trim();
  if (!heading) return text;
  if (text === heading) return '';
  const lines = text.split('\n');
  if ((lines[0] ?? '').trim() === heading) return lines.slice(1).join('\n').trim();
  if (text.startsWith(heading)) return text.slice(heading.length).replace(/^[\s:–—-]+/, '').trim();
  return text;
}
