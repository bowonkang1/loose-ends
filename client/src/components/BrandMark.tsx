export function BrandMark({ className = 'size-6' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path
        d="M6.8 18.2c.3-5.4 4.2-9.2 9-8.6 4.4.5 6.1 5.1 10.2 5.4 2.8.2 4.6-1.7 4.4-4.1-.2-2.9-3-4.4-5.9-3.8-4.4.8-5.7 5.6-10.2 6.4C9.6 14.2 6.4 16.4 6 20.6c-.5 4.4 3 7.8 7.4 7.2 3.4-.5 5.4-3.5 8.4-3.1"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        className="text-accent"
        style={{ strokeDasharray: 80, animation: 'le-thread 1.1s var(--ease-out) both' }}
      />
    </svg>
  );
}

/** Continuity along a hairline: filled knots are complete, the ring is next. */
export function ThreadProgress({ total, done, label }: { total: number; done: number; label?: string }) {
  const n = Math.max(total, 1);
  const pct = n <= 1 ? (done > 0 ? 100 : 0) : (Math.min(done, n - 1) / (n - 1)) * 100;
  return (
    <div className="relative flex h-3 w-full max-w-xs items-center justify-between" aria-label={label ?? `${done} of ${total}`}>
      <span className="absolute inset-x-[3px] top-1/2 h-px -translate-y-1/2 bg-line" />
      <span
        className="absolute left-[3px] top-1/2 h-px origin-left -translate-y-1/2 bg-accent"
        style={{ width: `calc(${pct}% - 6px)`, animation: 'le-draw 500ms var(--ease-out) both' }}
      />
      {Array.from({ length: n }, (_, i) => (
        <span
          key={i}
          className={`relative z-[1] size-1.5 rounded-full ${
            i < done ? 'bg-accent' : i === done ? 'bg-surface ring-1 ring-accent' : 'bg-surface ring-1 ring-line'
          }`}
        />
      ))}
    </div>
  );
}
