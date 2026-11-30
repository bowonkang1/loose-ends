# HANDOFF: Loose Ends

A starting point for a new development session. Read this first, then `AGENT.md` (architecture), `SAFETY.md` (enforced protections), `PHASE_5_REPORT.md` (Phase 5 implementation) and `PHASE_5_5_REPORT.md` (latest real-model results).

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
                                       ▲                                    │
              agent_control (active / paused / stopped) ── read before every run, record and (stopped) tool call
                                                                            ▼
                                       agent_audit_events (append-only) ──► GET /api/agent/stream (SSE)
```
- **Express API** (`server/src/app.ts`) binds to loopback only, with a Host allowlist and protection for mutating requests.
- **React/Vite client** (`client/`): product UI on the Phase 5 APIs (intentions, records, decisions, agent control, SSE, inbox).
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
| 5.5 | Real-model validation of Phase 5 (one run per dataset; no code changes) |
| 6 | Graphify as offline developer tooling (code graph of the repo, architecture findings); Treg deferred |
| 5.6 | Semantic-safety rules in `update_intention` (`statedAs` for conditions, completed is final, replacement must be evidenced), prompt clarifications, product positioning. Not yet validated with a real model |
| 5 | Budget-aware bounded continuation; deterministic context retrieval; persistent pause / cancel / emergency stop with API; SSE monitoring and an append-only audit trail; user-decided proposals (`propose_change`) |

Local commits: `1f036d1` (foundation), `dad28f8` (dataset), `9442f58` (ingestion), `b135e15` (agent through 4.7), `8592273` (Phase 4.8), `06c895f` (Phase 5), then the Phase 5.5 results (`2dfd429`). Phase 5.6: "feat: strengthen semantic safety and refine commitment tracking scope".

## Important files
- `server/src/agent/`:
  - `runtime.ts`: claim, per-record conversation, coverage review, acknowledgement, budget-aware continuation, pause / cancel / emergency stop;
  - `context.ts`: deterministic candidate retrieval; `control.ts`: persistent control mode;
  - `gateway.ts`: the only path from a tool call to execution;
  - `tools.ts`: the 13 tools (Phase 5 added `propose_change`);
  - `prompt.ts`: instructions; their rules are also enforced in code;
  - `trust-policy.ts`, `verify.ts` (postconditions), `budget.ts`, `events.ts` (events + audit trail), `providers/`;
  - `port.ts`: the queue interface.
- `server/src/services/`:
  - `intentions.ts`: the only way state changes;
  - `records.ts`, `ingestion.ts`, `queue.ts`, `demo.ts`, `proposals.ts` (user decisions).
- `server/src/routes/agent.ts` (status, control, stream, audit), `routes/proposals.ts`.
- `server/src/sources/`: `synthetic.ts` (trusted, labeled simulated), `inbox.ts`, `external.ts` (untrusted input).
- `server/src/db/migrations/0001`–`0006`: frozen once committed; add new files rather than editing them.
- `server/tests/`: 369 tests. `support/score-run.ts` is the evaluation-only scorer.
- `fixtures/synthetic/<dataset>/`: the agent-visible input.
- `evaluation/<dataset>/expected-outcomes.json`: never read by production code.
- `evaluation/runs/`: sanitized real-run results.

## Database (SQLite, schema v6)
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
| `agent_runs`, `agent_run_records`, `tool_events` | Run history and audit (`agent_runs.stop_reason` since v6) |
| `agent_control` | One row: `active` / `paused` / `stopped`, reason, actor (v6) |
| `agent_audit_events` | Append-only, content-free events with a strictly increasing `seq` (v6) |
| `change_proposals` | Agent proposals; decided once, by the user (v6) |

Database triggers enforce immutability, the order of transitions, and the block on external tasks.

## Agent runtime and gateway
- **Wake-up:** the agent wakes when records are queued (inbox, API or demo), if the control mode is `active`, and claims at most 5 records.
- **Context:** before each record, up to 6 existing intentions are retrieved by word, thread and people overlap and shown as `context_candidates` (suggestions only).
- **One conversation per record**, at most 24 turns.
- **Coverage review:** before acknowledging a record, the runtime asks the model up to twice to account for every item in it via `submit_coverage`. The backend checks each claimed handling against the recorded evidence. Coverage is informational and never fails a record.
- **Acknowledgement:** a record is marked processed only after the deterministic postconditions pass.
- **Run limits:** 80 model requests, 150 tool calls, 250k tokens, $0.50 and 4 minutes per run, plus an optional cumulative cap (`AGENT_TOTAL_BUDGET_USD`, with `AGENT_BUDGET_PRIOR_SPEND_USD` for spend in other databases).
- **Gateway order:** execution permission → budget → allowlist → JSON and Zod validation → policy → (for writes) execution permission, cancellation and claim ownership → execute → audit + events.
- **Continuation:** after a budget or time stop, `drain()` chains another bounded run (≤ 10 per wake-up) if progress was made; never after cancel, pause, emergency stop, failures or an exhausted cumulative budget. A record that is not started because the run can't afford it is released untouched; one that exhausts a run twice is failed.
- **Control:** pause (finish the current record, then stop), cancel (abort and pause), emergency stop (abort, refuse every call, persist `stopped`, resume only with acknowledgement). See `AGENT.md` and `PHASE_5_REPORT.md` §6–7 for guarantees and limits.
- **Monitoring:** `GET /api/agent/status`, `GET /api/agent/stream` (SSE with replay), `GET /api/agent/events`, `GET /api/agent/runs/:id` (reconstruction); event schema in `PHASE_5_REPORT.md` §8.
- **Proposals:** `propose_change` (only for unknown-reliability evidence of completed, withdrawn or superseded) → `POST /api/proposals/:id/decision` by the user → re-validated, applied as a user transition or marked stale.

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
- Execution control persists; nothing is acknowledged after an abort; the model can't decide proposals; the audit trail and proposals can't be edited or deleted.

## Environment
- Copy `.env.example` to `.env`; it is git-ignored. Never print or commit keys.
- For the real model:
  - `AGENT_ENABLED=true`, `AGENT_PROVIDER=openai`, `OPENAI_API_KEY=…`, `OPENAI_MODEL=gpt-5.4-mini`;
  - **`AGENT_REASONING_EFFORT=none`**: other values are rejected when tools are used;
  - `AGENT_MAX_TURNS_PER_RECORD=24`, `AGENT_MAX_TOOL_CALLS=150`, `AGENT_MAX_MODEL_REQUESTS=80`.
- Phase 5 settings (defaults in `.env.example`): `AGENT_CONTEXT_CANDIDATES=6`, `AGENT_COST_SAFETY_MARGIN=1.1`, `AGENT_MAX_RUNS_PER_DRAIN=10`.
- A persisted `paused` or `stopped` mode survives restarts: resume with `POST /api/agent/control/resume` (`{"acknowledgeEmergencyStop": true}` after a stop).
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

**Phase 5.5** (real model, frozen code `750b3ff2…`, same configuration for both sets, default 250k per-run token limit, retrieval on):

| | Processed | Recall | Precision | F1 | Final state | Eligible task | Forbidden | Est. cost |
|---|---|---|---|---|---|---|---|---|
| Benchmark | 23/23 (4 automatic continuations) | 12/12 | 12/12 | 1.00 | 10/12 | 1/1 | 1 (pottery) | $0.90 |
| Student (`aiko-tanaka`) | 13/17 (phase budget exhausted; 4 pending) | 5/6 | 5/5* | 0.909* | 3/6 | 1/1 | 0 | $0.45 |

\* Not comparable with Phase 4.8: the unprocessed records include the one behind its false positives.

What these runs show:
- **Continuation:** bounded continuation fixed the incomplete processing seen in Phase 4.8.
- **Retrieval:** every candidate that should have been linked was retrieved. The failures are now relation choice (Seoul: reaffirm instead of supersede), deadlines read as prerequisites (pottery), and a related-but-different candidate being merged (revised timeline).
- **Causality:** there was no retrieval-off comparison, so no improvement can be attributed to retrieval alone. Details are in `PHASE_5_5_REPORT.md`.

## Known limitations
- Natural-language interpretation is probabilistic: the agent can make semantic mistakes even when every structural safeguard passes. Since Phase 5.6, some declarations (such as `statedAs` for conditions) are required, but they are the model's own and can't be verified by code.
- Precision on wishes and deferrals has been the weakest point.
- Multi-item records were often handled only partly. Phase 4.8 adds the coverage review, but the model can still mark items "no action" wrongly; the code can only check consistency.
- The model often fails to link new evidence (approvals, confirmations by others) to the right existing intention. Phase 5 adds deterministic candidate retrieval for this; its effect is unmeasured, and lexical retrieval misses paraphrases.
- The per-run token limit no longer cuts batches blindly (budget reserve + continuation), but one very long record can still stop mid-conversation; it is released and retried, at most twice.
- A full benchmark run costs about $0.90 (estimated) with coverage review and retrieval, so plan evaluation budgets per dataset.
- Inbox and API records can't complete intentions automatically; the agent proposes and the user decides.
- Cancellation can't undo committed writes; aborted provider requests may still be billed.
- No authentication; the server is for a single local user.
- The model runs without reasoning (`reasoning_effort=none`), a limit of Chat Completions with tools for this model.

## Roadmap
**Status:** Phase 5 is implemented and committed (`06c895f`). Phase 5.5, the real-model validation, is complete and documented, with no code changes.

**Product scope:**
- **In scope:** explicit commitments, evidence-backed changes and conditional plans.
- **Out of scope:** claims to understand a person's private thoughts or emotions. Wishes, hesitations and moods are not intentions.

**Pending phases:**
- **Phase 5.6 — done:** focused semantic safety and product scope (see `PHASE_5_6_REPORT.md`). Its effect on accuracy is unmeasured; a short real-model run (benchmark + `aiko-tanaka`) would measure it if budget is approved.
- **Phase 6 — done (uncommitted): Graphify as offline developer tooling** (`scripts/graphify-architecture.sh`, `PHASE_6_REPORT.md`): a code knowledge graph of the server, client and migrations used for the Phase 7 architecture questions. It is not a runtime integration and doesn't by itself qualify for the main Graphify challenge. **Treg is deferred.**
- **Phase 7 — product UI on the Phase 5 APIs** (`PHASE_5_REPORT.md` §15): implemented in `client/`.
- **Phase 8 — final evaluation:** the reserved datasets (`devika-rao`, `gabriel-mendes`), the official Trap Pack, and final safety validation. Budget enough for every dataset to finish (about $0.45–0.90 each).
- **Phase 9 — submission:** documentation, demo recording, repository publication.
