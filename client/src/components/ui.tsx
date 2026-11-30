import type { ReactNode } from 'react';
import { TONE_BAR, TONE_TEXT, type Tone } from '../lib/labels.ts';

export function PageHeader({
  kicker,
  title,
  description,
  actions,
}: {
  kicker?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="mb-7 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="max-w-xl">
        {kicker && <p className="le-kicker mb-2.5">{kicker}</p>}
        <h1 className="le-title">{title}</h1>
        {description && <p className="le-lede mt-3 max-w-lg">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Crumb({ href, children }: { href: string; children: ReactNode }) {
  return (
    <p className="mb-5">
      <a href={href} className="le-support text-muted transition-colors duration-150 hover:text-ink">
        {children}
      </a>
    </p>
  );
}

export function EmptyState({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="le-panel px-5 py-6">
      <h2 className="le-card text-ink">{title}</h2>
      <p className="mt-2 le-body text-muted">{body}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function HowIWork() {
  return (
    <ol className="space-y-3 le-support text-muted">
      <li>
        <span className="le-kicker mr-2">1</span>
        Write a plan, a wait, or news.
      </li>
      <li>
        <span className="le-kicker mr-2">2</span>
        I only speak when something actually moved.
      </li>
      <li>
        <span className="le-kicker mr-2">3</span>
        I ask before closing a note you type.
      </li>
    </ol>
  );
}

export function ErrorNote({ message }: { message: string }) {
  return (
    <p role="alert" className="border-l-2 border-danger py-1 pl-3 text-sm text-danger">
      {message}
    </p>
  );
}

export function StatusWord({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1.5 le-caption font-medium ${TONE_TEXT[tone]}`}>
      <span className={`h-px w-2.5 ${TONE_BAR[tone]}`} aria-hidden />
      {children}
    </span>
  );
}

/** Relation or condition as colored type — not a pill. */
export function QuietMark({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`le-caption font-medium tracking-wide ${TONE_TEXT[tone]}`}>{children}</span>;
}

export function TextFilter({
  value,
  options,
  onChange,
}: {
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-2 le-support">
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onChange(opt.value)}
            className={
              active
                ? 'font-medium text-ink underline decoration-accent decoration-1 underline-offset-[6px]'
                : 'text-muted transition-colors duration-150 hover:text-ink'
            }
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export function Button({
  children,
  onClick,
  disabled,
  tone = 'accent',
  type = 'button',
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  tone?: 'accent' | 'quiet' | 'danger';
  type?: 'button' | 'submit';
}) {
  const styles = {
    accent: 'bg-accent text-white hover:bg-[#3651c9]',
    quiet: 'bg-transparent text-ink ring-1 ring-line hover:bg-surface',
    danger: 'bg-transparent text-danger ring-1 ring-danger/30 hover:bg-danger-soft',
  } as const;
  const off = 'cursor-not-allowed bg-transparent text-muted ring-1 ring-line';
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex h-8 items-center rounded-lg px-3.5 le-support font-medium tracking-[-0.01em] transition-[background-color,transform] duration-150 ease-[var(--ease-out)] active:translate-y-px ${disabled ? off : styles[tone]}`}
    >
      {children}
    </button>
  );
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  danger,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/15 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-sm border border-line bg-surface p-5 shadow-[var(--shadow-quiet)]">
        <h2 className="le-body font-semibold">{title}</h2>
        <p className="mt-2 le-support text-muted">{body}</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button tone="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button
            tone={danger ? 'danger' : 'accent'}
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block le-caption font-medium tracking-wide text-muted">{label}</span>
      {children}
    </label>
  );
}

export function Wait({ children = 'Reading…' }: { children?: ReactNode }) {
  return <p className="le-support text-muted">{children}</p>;
}

export const inputClass =
  'w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 le-body text-ink placeholder:text-muted/70 transition-[border-color] duration-150 focus:border-accent focus:outline-none';
