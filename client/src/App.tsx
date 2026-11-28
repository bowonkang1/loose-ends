import { CircleAlert, CircleCheck, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fetchHealth, type HealthResponse } from './api.ts';

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; health: HealthResponse }
  | { kind: 'error'; message: string };

/** Foundation placeholder: verifies client ↔ server connectivity. Not the final UI. */
export function App() {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    fetchHealth()
      .then((health) => setState({ kind: 'ready', health }))
      .catch((err: unknown) =>
        setState({ kind: 'error', message: err instanceof Error ? err.message : String(err) }),
      );
  }, []);

  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-6 px-4 text-slate-800">
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">Loose Ends</h1>
        <p className="mt-1 text-slate-500">Not everything unfinished needs to be finished.</p>
      </header>

      <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="mb-2 text-sm font-medium uppercase tracking-wide text-slate-500">Backend status</h2>
        {state.kind === 'loading' && (
          <p className="flex items-center gap-2">
            <LoaderCircle className="size-4 animate-spin" /> Checking…
          </p>
        )}
        {state.kind === 'error' && (
          <p className="flex items-center gap-2 text-red-600">
            <CircleAlert className="size-4" /> Unreachable: {state.message}
          </p>
        )}
        {state.kind === 'ready' && (
          <div className="space-y-1">
            <p
              className={`flex items-center gap-2 ${state.health.status === 'ok' ? 'text-emerald-700' : 'text-amber-600'}`}
            >
              {state.health.status === 'ok' ? <CircleCheck className="size-4" /> : <CircleAlert className="size-4" />}
              {state.health.service}: {state.health.status}
            </p>
            <p className="text-sm text-slate-500">
              Database schema v{state.health.database.schemaVersion ?? '?'} (expected v
              {state.health.database.expectedSchemaVersion}) · up {state.health.uptimeSeconds}s
            </p>
          </div>
        )}
      </section>
    </main>
  );
}
