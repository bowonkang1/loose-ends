# loose-ends
An autonomous agent that discovers forgotten commitments, tracks changing intentions, and reconciles unfinished plans with new evidence.

> "Not everything unfinished needs to be finished."

Built for the Agentware 2026 Hackathon (track: Life Admin). **Status: foundation phase.** The data model, its integrity rules, and the safety boundaries are in place; **the AI agent itself is not implemented yet.**

## Quickstart

```bash
nvm use            # Node 24 LTS (see .nvmrc); Node 22.22+ and 26 also verified
npm ci             # ~10 s; no compiler needed (see "Install notes")
npm run verify     # type checks + tests + client build
npm run dev        # API on http://127.0.0.1:3001, UI on http://127.0.0.1:5173
```

Open http://127.0.0.1:5173. The page shows the backend health status. No `.env` is needed; copy `.env.example` to `.env` only to override defaults.

### Verified setups

A clean `npm ci` followed by `npm run verify` and a dev-server health check through the client proxy was run on:

| Node | npm | OS | Result |
|---|---|---|---|
| 26.7.0 | 11.19.0 | macOS 14 (arm64) | pass |
| 24.22.3 | 11.21.3 | macOS 14 (arm64), cold npm cache | pass (install 6 s, total 14 s) |
| 22.22.0 | 10.9.11 | macOS 14 (arm64) | pass |
| 22.18.0 | 10.9.11 | macOS 14 (arm64) | **refused** by `engine-strict` (chokidar 6 needs Node ≥ 22.22) |

**Not yet verified:** Linux and Windows. `better-sqlite3` ships prebuilt binaries for both (x64/arm64, glibc and musl), but nobody has run an install there yet.

### Install notes

- `.npmrc` sets `ignore-scripts=true`. `better-sqlite3` loads its bundled prebuilt binary, so you don't need Python or a C++ toolchain, and npm 10 and npm 11 behave the same. If your platform has no prebuilt binary, run `npm rebuild better-sqlite3 --ignore-scripts=false` (this needs a C++ toolchain).
- `.npmrc` also sets `engine-strict=true`, so an unsupported Node version fails immediately with a clear message.
- Supported Node versions: `^22.22.0 || ^24.0.0 || >=26.0.0`. Node 23 and 25 are excluded because Vitest doesn't support them. The server runs TypeScript directly through Node's built-in type stripping.
- Both servers bind to `127.0.0.1` only.

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Server (watch mode) and client together |
| `npm run verify` | Type checks, all tests, and the client build |
| `npm run typecheck` | Type-check both workspaces |
| `npm test` | Vitest in both workspaces |
| `npm run db:migrate` | Apply SQLite migrations (the server also does this on startup) |
| `npm run build` | Client production build |

## Implemented vs. planned

**Implemented (each item has regression tests in `server/tests/`):**
- SQLite schema v2:
  - nine-status intention lifecycle
  - conditional intentions (`intention_conditions`)
  - evidence links and an append-only transition history
  - tasks
  - agent runs and tool events
- Integrity rules:
  - frozen migrations
  - original records are immutable
  - history can't be deleted
  - evidence and conditions must belong to the same intention
  - status changes only through a recorded transition
- Transactional services for record ingestion and intention changes, including evidence and lifecycle rules
- Safety:
  - loopback-only servers
  - error logs that can't leak record content
  - external and irreversible actions are blocked
- `GET /api/health` and a placeholder status page
- A synthetic dataset (`fixtures/synthetic/noa-lindqvist/`): one fictional person, 44 record deliveries (41 distinct) in an initial snapshot plus five weekly batches, and a sandbox loader (`server/src/sources/synthetic.ts`)
- Evaluation targets for 13 scenarios plus an end-to-end demo (`evaluation/noa-lindqvist/`). These are targets only, kept separate from agent input, and are not agent results

**Planned (not implemented):**
- the autonomous agent (record extraction, reconciliation, LLM reasoning)
- automatic triggers (Chokidar)
- live monitoring (SSE)
- an approval workflow for external actions
- the final UI
- Trap Pack scenarios (the project's own adversarial cases are in `evaluation/`; the official Agentware Trap Pack has not been run)
- An evaluation harness that runs the agent over the batches and scores it against `expected-outcomes.json`
- trace writing
- Treg and Graphify integrations

See [AGENT.md](AGENT.md) for the lifecycle and data model and [SAFETY.md](SAFETY.md) for the safety posture.
