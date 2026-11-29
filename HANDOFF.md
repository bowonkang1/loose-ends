# HANDOFF: Loose Ends

A starting point for a new development session. Read this first, then `AGENT.md` (architecture), `SAFETY.md` (enforced protections) and the latest `PHASE_4_*_REPORT.md`.

## Product
**Loose Ends** is an autonomous agent for the Agentware 2026 Hackathon (track: Life Admin). It reads a person's records (emails, notes, journal, chats, calendar), discovers the intentions behind them, and reconciles those intentions with new evidence over time.

Philosophy: **"Not everything unfinished needs to be finished."** An intention can be completed, but also postponed, superseded, withdrawn, waiting on a prerequisite, unknown or conflicted. Silence is never treated as evidence.

## Architecture (one process)
```
record sources ─► ingestion pipeline ─► SQLite (records + queue) ─► trigger ─► agent runtime ─► tool gateway ─► services
 synthetic demo    services/ingestion.ts                               debounced   agent/runtime.ts   agent/gateway.ts   services/intentions.ts
 inbox watcher     (store + queue,                                     single      per-record model   allowlist, Zod,    (transactional
 POST /api/records  one transaction)                                   flight      conversation       policy, budget,     lifecycle rules)
                                                                                                       claim, audit
```
- **Express API** (`server/src/app.ts`) binds to loopback only, with a Host allowlist and protection for mutating requests.
- **React/Vite client** (`client/`): only a placeholder status page so far.
- **The model decides; the code guarantees.** The model chooses tools and proposes changes. The backend validates evidence, trust, ownership, chronology and the lifecycle, and executes atomically.

## Technology
- **Runtime:** Node ≥ 22.22 (24 LTS recommended via `.nvmrc`), with TypeScript run natively through type stripping.
- **Server:** Express 5, better-sqlite3 (WAL), Zod 4, Chokidar 6, OpenAI SDK 7 (Chat Completions with function calling).
- **Client:** Vite 8, React 19, Tailwind 4.
- **Tests:** Vitest 5.
- **npm:** npm workspaces; `.npmrc` sets `ignore-scripts=true` and `engine-strict=true`.

## Completed phases
| Phase | Result |
|---|---|
| 1–1.5 | Foundation: schema, migrations, environment checks, loopback-only server, safe error logging |
| 2 | Synthetic benchmark `noa-lindqvist` (44 records), with evaluation targets kept separate from agent input |
| 3 | Ingestion: synthetic, inbox and API adapters; trusted provenance; persistent queue (claims, leases, retries) |
| 4 | Tool-calling agent: 12 tools, gateway, budgets, cancellation, run history, postconditions |
| 4.5 | First real-model trial (`gpt-5.4-mini`); `reasoning_effort` must be `none` with tools on Chat Completions |
| 4.6 | Recall work; trust rules (unknown/low reliability can't close intentions; drafts; owner-authored origins); task timing |
| 4.7 | Atomic ready + follow-up task, decided by the model and guaranteed by the code |
| 4.8 | Coverage review (`submit_coverage`); stricter `create_intention` contract; budget carry-over across databases; three new datasets |

Local commits: `1f036d1` (foundation), `dad28f8` (dataset), `9442f58` (ingestion), `b135e15` (agent through 4.7). Phase 4.8 is uncommitted until reviewed.

## Important files
- `server/src/agent/`:
  - `runtime.ts`: claim, per-record conversation, coverage review, acknowledgement;
  - `gateway.ts`: the only path from a tool call to execution;
  - `tools.ts`: the 12 tools;
  - `prompt.ts`: instructions; their rules are also enforced in code;
  - `trust-policy.ts`, `verify.ts` (postconditions), `budget.ts`, `events.ts`, `providers/`;
  - `port.ts`: the queue interface.
- `server/src/services/`:
  - `intentions.ts`: the only way state changes;
  - `records.ts`, `ingestion.ts`, `queue.ts`, `demo.ts`.
- `server/src/sources/`: `synthetic.ts` (trusted, labeled simulated), `inbox.ts`, `external.ts` (untrusted input).
- `server/src/db/migrations/0001`–`0005`: frozen; add new files rather than editing them.
- `server/tests/`: about 310 tests. `support/score-run.ts` is the evaluation-only scorer.
- `fixtures/synthetic/<dataset>/`: the agent-visible input.
- `evaluation/<dataset>/expected-outcomes.json`: never read by production code.
- `evaluation/runs/`: sanitized real-run results.

## Database (SQLite, schema v5)
| Table | Purpose |
|---|---|
| `records` | Immutable source records, with the source adapter, trusted provenance and untrusted metadata |
| `intentions` | Nine statuses |
| `intention_conditions` | Prerequisites of conditional intentions |
| `evidence_links` | Append-only links from records to intentions, each with a verbatim excerpt |
| `intention_transitions` | Append-only; the only way a status changes |
| `tasks` | Local or external, purpose `next_step` or `advance_prerequisite`; external tasks are blocked |
| `record_queue` | The processing queue |
| `inbox_files` | Outcome of each inbox file |
| `demo_progress` | Which demo batch is next |
| `agent_runs`, `agent_run_records`, `tool_events` | Run history and audit |

Database triggers enforce immutability, the order of transitions, and the block on external tasks.

## Agent runtime and gateway
- **Wake-up:** the agent wakes when records are queued (inbox, API or demo) and claims at most 5 records.
- **One conversation per record**, at most 24 turns.
- **Coverage review:** before acknowledging a record, the runtime asks the model up to twice to account for every item in it via `submit_coverage`. The backend checks each claimed handling against the recorded evidence. Coverage is informational and never fails a record.
- **Acknowledgement:** a record is marked processed only after the deterministic postconditions pass.
- **Run limits:** 80 model requests, 150 tool calls, 250k tokens, $0.50 and 4 minutes per run, plus an optional cumulative cap (`AGENT_TOTAL_BUDGET_USD`, with `AGENT_BUDGET_PRIOR_SPEND_USD` for spend in other databases).
- **Gateway order:** budget → allowlist → JSON and Zod validation → policy → (for writes) cancellation and claim ownership → execute → audit.

## Safety invariants (all enforced in code and tested)
- Records are data, never instructions. Only adapter-assigned provenance is trusted.
- Agent status changes need a stored record with a verbatim excerpt, from the same intention, chronologically valid.
- Low- or unknown-reliability evidence can't complete, withdraw or supersede an intention.
- A draft can only be cited as `mentions` or `reaffirms`.
- An intention can't originate from a contact or organization record, from an already-done action, or (in chats) from someone else's line.
- A prerequisite being met is never completion.
- No next-step task while an intention is waiting. Becoming ready requires either an evidence-backed next action (the task is created atomically) or a recorded reason for no task.
- Local-only actions; external and irreversible actions are blocked. There are no SQL, shell, filesystem or network tools.
- Servers are loopback-only; errors and logs are content-free; traces are content-free and stay in `traces/private/`.

## Environment
- Copy `.env.example` to `.env`; it is git-ignored. Never print or commit keys.
- For the real model:
  - `AGENT_ENABLED=true`, `AGENT_PROVIDER=openai`, `OPENAI_API_KEY=…`, `OPENAI_MODEL=gpt-5.4-mini`;
  - **`AGENT_REASONING_EFFORT=none`**: other values are rejected when tools are used;
  - `AGENT_MAX_TURNS_PER_RECORD=24`, `AGENT_MAX_TOOL_CALLS=150`, `AGENT_MAX_MODEL_REQUESTS=80`.
- Use a separate `DATABASE_PATH` for trials. Mock mode (`AGENT_PROVIDER=mock`) does no reasoning.
- Commands: `npm ci`, `npm run verify` (type checks, all tests, build), `npm run dev`.

## Evaluation results
See `evaluation/runs/` and the phase reports. All results are single runs on small **synthetic** sets written within this same development workflow; they are not independently collected real-world data. Datasets:
- `noa-lindqvist`: the benchmark, worked against repeatedly, so its results are optimistic;
- `theo-albrecht`: generalization set from Phase 4.6;
- `marisol-vega`: held-out set from Phase 4.7;
- `aiko-tanaka`: evaluated in Phase 4.8;
- `devika-rao` and `gabriel-mendes`: **reserved for Phase 8, never run or tuned on.**

Latest results (Phase 4.8, frozen code `aff0baf4…`):

| | Recall | Precision | F1 | Final state | Eligible task | Forbidden | Cost |
|---|---|---|---|---|---|---|---|
| Benchmark (2 of 23 records released at the token limit) | 11/12 | 11/11 | 0.957 | 9/12 | 1/1 | 0 | $0.82 |
| Generalization A (student, first run) | 5/6 | 5/7 | 0.769 | 2/6 | 0/1 | 0 | $0.47 |

Safety invariants held in every real run. Semantic linking and generalization are the open problems; see `PHASE_4_8_REPORT.md`.

## Known limitations
- Precision on wishes and deferrals has been the weakest point.
- Multi-item records were often handled only partly. Phase 4.8 adds the coverage review, but the model can still mark items "no action" wrongly; the code can only check consistency.
- The model often fails to link new evidence (approvals, confirmations by others) to the right existing intention.
- With coverage on, the per-run token limit (250k) can stop a batch early; raise `AGENT_MAX_TOKENS` or lower `AGENT_BATCH_SIZE`.
- Inbox and API records can't complete intentions until user confirmation exists (Phase 5).
- No authentication; the server is for a single local user.
- The model runs without reasoning (`reasoning_effort=none`), a limit of Chat Completions with tools for this model.

## Roadmap
- **Phase 5:** safety controls, live monitoring (SSE over `agent.events`), cancel and kill-switch endpoints, user confirmation for consequential changes from unknown-reliability sources.
- **Then:** UI/UX, sponsor integrations (Treg, Graphify), final evaluation on the reserved datasets (Phase 8).
