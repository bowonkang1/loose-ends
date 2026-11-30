import { useMemo, useState, type ReactNode } from 'react';
import { Menu, X } from 'lucide-react';
import type { AgentStatus } from '../api.ts';
import { fetchAgentStatus, fetchProposals } from '../api.ts';
import { usePoll } from '../hooks/usePoll.ts';
import { href, type Route } from '../lib/route.ts';
import { BrandMark } from './BrandMark.tsx';

const PRIMARY = [
  { name: 'home' as const, href: href({ name: 'home' }), label: 'Home' },
  { name: 'intentions' as const, href: href({ name: 'intentions' }), label: 'My plans' },
  { name: 'records' as const, href: href({ name: 'records' }), label: 'Notes' },
];

const SECONDARY = [
  { name: 'guide' as const, href: href({ name: 'guide' }), label: 'Example' },
  { name: 'agent' as const, href: href({ name: 'agent' }), label: 'Activity' },
];

function navActive(route: Route, name: string) {
  if (name === 'home') return route.name === 'home';
  if (name === 'intentions') return route.name === 'intentions' || route.name === 'intention';
  if (name === 'records') return route.name === 'records' || route.name === 'record';
  if (name === 'guide') return route.name === 'guide';
  if (name === 'agent') return route.name === 'agent' || route.name === 'run';
  return false;
}

function controlAwareState(status: AgentStatus | null): string {
  if (!status) return 'checking';
  if (status.state === 'not_configured') return status.control.mode === 'active' ? 'not_configured' : status.control.mode;
  return status.state;
}

function stateLabel(status: AgentStatus | null) {
  const state = controlAwareState(status);
  if (state === 'not_configured') return 'Reading off';
  if (state === 'checking') return 'Checking';
  if (state === 'idle') return 'I’m listening';
  return state.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

function stateDot(status: AgentStatus | null) {
  const state = controlAwareState(status);
  if (state === 'running') return 'bg-mint animate-[le-pulse-dot_1.6s_ease-in-out_infinite]';
  if (state === 'stopped') return 'bg-danger';
  if (state === 'paused' || state === 'pausing' || state === 'blocked') return 'bg-amber';
  if (state === 'idle') return 'bg-accent';
  return 'bg-line';
}

function NavList({
  route,
  items,
  pending,
  onNavigate,
}: {
  route: Route;
  items: { name: string; href: string; label: string }[];
  pending?: number;
  onNavigate: () => void;
}) {
  return (
    <div className="flex flex-col">
      {items.map((item) => {
        const active = navActive(route, item.name);
        const count = item.name === 'home' && pending ? pending : undefined;
        return (
          <a
            key={item.label}
            href={item.href}
            onClick={onNavigate}
            className={`group relative flex items-center justify-between py-1.5 pl-3 le-support tracking-[-0.01em] transition-colors duration-150 ${
              active ? 'font-medium text-ink' : 'text-muted hover:text-ink'
            }`}
          >
            <span
              className={`absolute top-2 bottom-2 left-0 w-px transition-colors duration-150 ${
                active ? 'bg-accent' : 'bg-transparent group-hover:bg-line'
              }`}
            />
            {item.label}
            {typeof count === 'number' && count > 0 && <span className="tabular-nums le-caption text-accent">{count}</span>}
          </a>
        );
      })}
    </div>
  );
}

export function Shell({ route, children }: { route: Route; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const loadStatus = useMemo(() => () => fetchAgentStatus(), []);
  const loadPending = useMemo(() => () => fetchProposals({ status: 'pending', limit: 1 }), []);
  const { data: status } = usePoll(loadStatus, 4000);
  const { data: pending } = usePoll(loadPending, 8000);
  const close = () => setOpen(false);

  const brand = (
    <a href={href({ name: 'home' })} className="flex items-center gap-2" onClick={close}>
      <BrandMark />
      <span className="le-body font-semibold tracking-[-0.03em]">
        loose ends<span className="text-accent">.</span>
      </span>
    </a>
  );

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:bg-surface focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-52 flex-col border-r border-line bg-surface px-5 py-6 md:flex">
        <div className="mb-9">{brand}</div>
        <nav aria-label="Primary">
          <NavList route={route} items={PRIMARY} pending={pending?.total} onNavigate={close} />
        </nav>
        <nav className="mt-8 border-t border-line pt-4" aria-label="More">
          <NavList route={route} items={SECONDARY} onNavigate={close} />
        </nav>
        <div className="mt-auto border-t border-line pt-4">
          <p className="flex items-center gap-2 le-caption tracking-wide text-muted">
            <span className={`size-1.5 rounded-full ${stateDot(status)}`} />
            {stateLabel(status)}
          </p>
        </div>
      </aside>

      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-line bg-surface/90 px-4 py-2.5 backdrop-blur md:hidden">
        <a href={href({ name: 'home' })} className="flex items-center gap-2">
          <BrandMark className="size-5" />
          <span className="le-support font-semibold tracking-[-0.03em]">
            loose ends<span className="text-accent">.</span>
          </span>
        </a>
        <button type="button" aria-label={open ? 'Close menu' : 'Open menu'} onClick={() => setOpen((v) => !v)} className="p-1">
          {open ? <X className="size-4" strokeWidth={1.5} /> : <Menu className="size-4" strokeWidth={1.5} />}
        </button>
      </header>
      {open && (
        <div className="fixed inset-0 z-40 bg-ink/15 md:hidden" onClick={close}>
          <div className="h-full w-56 bg-surface px-5 py-6" onClick={(e) => e.stopPropagation()}>
            <div className="mb-8">{brand}</div>
            <nav aria-label="Primary">
              <NavList route={route} items={PRIMARY} pending={pending?.total} onNavigate={close} />
            </nav>
            <nav className="mt-8 border-t border-line pt-4" aria-label="More">
              <NavList route={route} items={SECONDARY} onNavigate={close} />
            </nav>
          </div>
        </div>
      )}

      <div className="md:pl-52">
        <main
          id="main"
          className="w-full max-w-[46rem] px-6 py-8 sm:px-10 sm:py-11"
          style={{ animation: 'le-enter 280ms var(--ease-out) both' }}
          key={
            route.name === 'intention' || route.name === 'record' || route.name === 'proposal' || route.name === 'run'
              ? route.name + route.id
              : route.name
          }
        >
          {children}
        </main>
      </div>
    </div>
  );
}
