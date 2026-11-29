# Phase 5 Report: Reliability, Context Retrieval, Safety and Live Monitoring

## 1. Executive summary

Phase 5 makes the agent's execution reliable, controllable and observable, and adds two semantic aids. All five subphases are implemented and tested.

| Subphase | Status |
|---|---|
| 5.0 Execution reliability | **Done.** Budget-aware record scheduling, bounded automatic continuation, visible blocked reasons, a bound on repeatedly over-budget records, a cost safety margin |
| 5.1 Context retrieval | **Done (deterministic).** Up to 6 candidate intentions per record, from word, thread and people overlap; suggestions only |
| 5.2 Execution control | **Done.** Persistent pause, resume, cancel and emergency stop, with guarded API endpoints |
| 5.3 Monitoring and audit | **Done.** 23 event types, an append-only audit table, an SSE stream with replay, run reconstruction |
| 5.4 Human approval | **Done, narrowly scoped.** The agent can propose consequential changes backed only by unknown-reliability evidence; only the user decides |

**Verification:**
- **Tests:** 355 server tests (42 new) and 5 client tests pass; type checks and the production build pass.
- **Mutation checks:** I disabled 14 safeguards one at a time. The tests caught 13; the 14th guard is unreachable by design (§12).
- **End-to-end:** a local run with the **mock provider** on a scratch database worked, including an emergency stop, a restart and an acknowledged resume.

**No paid requests were made.** Whether context retrieval improves semantic accuracy (the main Phase 4.8 failure) is **not yet measured**; it needs a real-model run. Phase 4.8's accuracy results are unchanged.

## 2. Implementation changes by subphase

| Subphase | Files | Change |
|---|---|---|
| 5.0 | `agent/runtime.ts`, `config/env.ts`, `agent/setup.ts` | Per-record budget reserve; `drain()` continuation rules; `stop_reason` per run; repeat-release bound; `AGENT_COST_SAFETY_MARGIN` and `AGENT_MAX_RUNS_PER_DRAIN`; non-persistent `shutdown()` |
| 5.1 | `agent/context.ts` (new), `agent/prompt.ts`, `agent/runtime.ts` | `retrieveCandidates()`; `context_candidates` in the focus message; one prompt step; `AGENT_CONTEXT_CANDIDATES` |
| 5.2 | `agent/control.ts` (new), `agent/runtime.ts`, `agent/gateway.ts`, `routes/agent.ts`, `index.ts` | `agent_control` row; `pause`, `resume`, `cancel` and `emergencyStop`; the gateway checks execution permission before every call and again before writes; four `POST` endpoints; startup respects a persisted pause or stop |
| 5.3 | `agent/events.ts`, `agent/gateway.ts`, `agent/runtime.ts`, `routes/agent.ts` | Events persisted with `seq`; new event types; content-free decision summaries; `GET /api/agent/stream` (SSE); audit queries; run reconstruction (`changes`, `events`); richer status |
| 5.4 | `services/proposals.ts` (new), `routes/proposals.ts` (new), `agent/tools.ts`, `agent/verify.ts` | `propose_change` tool; proposal postcondition; list, detail and decision endpoints |
| Schema | `db/migrations/0006_execution_control.sql` | `agent_control`, `agent_audit_events` (append-only), `change_proposals` (decided once), `agent_runs.stop_reason` |

The agent now has 13 tools; `propose_change` is the only new one. Existing functionality is unchanged except four behaviors made deliberately stricter; I updated the tests that asserted the old behavior:
- **Cancel now also pauses the agent**, so it doesn't restart on its own.
- **Read calls are refused too** once a run is cancelled.
- **A record that exhausts the run budget twice is failed**, not retried forever.
- **There are more events per run.**

## 3. Architecture and rationale
- **Same architecture.** One process, one model, Chat Completions, SQLite. There's no new service, vector store, embedding API or second model.
- **The database is the source of truth for control.** The runtime reads `agent_control` before every run and every record. In emergency stop it is read again before every tool call and write. A control state is therefore never lost on restart, and the API can set it even when no agent is configured.
- **Audit table first, then live delivery.** Every event is inserted into `agent_audit_events` and receives its `seq` before listeners see it. That gives one total order for the SSE stream, for replay after reconnects and for the audit trail.
- **The model decides; deterministic code guarantees.** Retrieval only suggests; proposals only request. Applying a change still goes through the same services and trust rules.
- **Smallest reliable change.** Continuation lives in the existing `drain()` loop. The proposals path reuses `applyIntentionChange` with `actor: 'user'`. No existing table was rebuilt.

## 4. Execution recovery behavior
**Root cause of the Phase 4.8 interruption:**
- the per-run token budget (250k) is shared by up to 5 records;
- each request resends the whole conversation, so tokens per record grow with turns;
- the coverage review adds 1–2 turns per record.

The benchmark's last run used 35 requests for 5 records and stopped mid-record.

**What changed:**

| Situation | Behavior |
|---|---|
| Remaining run budget is below the average record so far | The next record is not started; it and the rest are released untouched (`run_budget_reserve`) |
| Run stops for `run_budget_reserve`, `budget_exhausted` or `timed_out` | `drain()` chains another bounded run, if progress was made, records are pending, the agent is `active` and the cumulative budget allows a worst-case request |
| Record released mid-conversation for budget reasons twice | Failed (`exceeds_run_budget`) on later claims without model requests, until its 3 attempts are used |
| No progress (nothing processed, failed or worked on) | Stops; `blocked: no_progress` |
| More than `AGENT_MAX_RUNS_PER_DRAIN` (10) runs | Stops; `blocked: continuation_limit`; the next wake-up continues |
| Provider or internal error, lost claim | Stops; `blocked: <reason>`; no automatic retry loop |
| Cumulative budget too low (after the safety margin) | No run starts; `blocked: total_budget_exhausted` |
| Cancellation, pause, emergency stop | Never continues automatically |
| Process crash or shutdown | Leases are recovered at startup; shutdown aborts without changing the control mode |

**Invariants that still hold:**
- Unfinished records are released without spending an attempt.
- Nothing is acknowledged after an abort.
- Committed changes stay committed.
- Re-processing is idempotent: creation is deduplicated, and repeated evidence and transitions are refused.

**Tested:** partial batches, interrupted runs (including a cancel after a write), restart recovery from abandoned claims, no duplicates on re-processing, no overlapping drains or runs, and the cost margin.

## 5. Context retrieval mechanism
`retrieveCandidates(db, record)` scans up to 500 intentions and scores each by deterministic overlap.

**Shared content words with the record** (generic stop words only, nothing dataset-specific):
- title and description: ×2 per word;
- conditions: ×3 per word if a condition is open, else ×2;
- recent evidence excerpts: +1 per word, at most 4.

**Context signals:**
- the same chat thread or email subject: +3;
- the same people (author and headers, owner excluded): +2.

**Thresholds:** score ≥ 3, or ≥ 5 for completed, withdrawn and superseded intentions.

**Bounds:** at most 6 candidates and 4,000 characters; 2 excerpts per candidate, each at most 160 characters.

**Each candidate lists:** id, title, status, conditions, matched signals, score, whether it's already linked, and excerpts labeled `untrusted_excerpt`.

The candidates go into the focus message as `context_candidates`. The system prompt gets one step: check each candidate against the evidence (an approval may satisfy a waiting condition; someone else's confirmation may complete a promise), then search for anything else. Retrieval changes nothing, `search_intentions` is still required before creation, and the agent can still search beyond the candidates.

**Tested:**
- approval evidence matching a waiting intention;
- a third party's confirmation in the same thread;
- several relevant and similar-but-distinct intentions (ranked, not merged);
- unrelated records and an empty database;
- closed intentions shown only on strong overlap;
- size bounds;
- injected text kept as untrusted data;
- the runtime wiring, with no side effects.

**Not claimed:** any accuracy improvement. These tests use small, generic, hand-written records. Real-model evidence is pending, and the reserved Phase 8 datasets were not used.

## 6. Kill switch implementation
Emergency stop (`POST /api/agent/control/emergency-stop`, or `runtime.emergencyStop()`):
1. **Persists `stopped`** in `agent_control`, with the reason and actor `user`.
2. **Aborts the active run's `AbortController`** with reason `emergency_stop`. The provider receives the signal, so an in-flight HTTP request is aborted.
3. **Refuses every further tool call.** The gateway checks the signal and the persisted mode before each call, and both again immediately before a write.
4. **Releases unfinished records without spending attempts.** Nothing is acknowledged after the abort.
5. **Requires an explicit resume.** `POST /api/agent/control/resume` without `{"acknowledgeEmergencyStop": true}` returns `409`, even after a restart.

`setEnabled(false)` (the earlier kill switch) now performs an emergency stop.

## 7. Cancellation guarantees and limitations
**Guaranteed (tested):**
- **Cancel during a model request:** the request is aborted and the record released.
- **Cancel before tool execution:** no call runs, not even reads.
- **Cancel or stop between a read and a write in the same response:** the write is refused.
- **No acknowledgement after an abort.**
- **No automatic restart** after cancel (the agent is paused) or emergency stop (stopped).

**Limitations:**
- **Committed transactions are not undone.** A write that completed before the cancel stays. The record is processed again later, and the tools make that idempotent.
- **Synchronous operations run to completion.** Tools and SQLite transactions can't be interrupted midway; the checks happen immediately before them, and nothing can interleave in between.
- **Provider-side cancellation is client-side only.** Aborting stops us waiting and discards the response; the provider may still process and bill the request. Its usage is then not recorded, so it isn't in the estimated cost.
- **Pause waits for the current record**, which can take up to the per-record turn and run-time limits.
- **Single process.** Control is read from the database, but coordination assumes one server process (as before).

## 8. Monitoring API and event schema
**Endpoints** (loopback-only, Host allowlist; mutations also need JSON, no cross-site request and an allowed Origin):

| Method & path | Purpose |
|---|---|
| `GET /api/agent/status` | `state` (`running`, `pausing`, `idle`, `paused`, `stopped`, `blocked`, or `not_configured`), control mode, reason, actor and time, `blockedReason`, `activeRun` (records, current record, counts, live usage and limits), queue counts, limits, `totalBudget` (cap, spent, prior spend, safety margin, remaining) |
| `POST /api/agent/control/pause` | `{reason?}` (snake_case code) |
| `POST /api/agent/control/resume` | `{acknowledgeEmergencyStop?}`; wakes the agent if records are pending |
| `POST /api/agent/control/cancel` | `{runId?}`; `409` if that run isn't active |
| `POST /api/agent/control/emergency-stop` | `{reason?}` |
| `GET /api/agent/stream` | SSE; `id` is the audit `seq`; replays after `Last-Event-ID` or `?since=`; 15 s heartbeat; at most 10 clients |
| `GET /api/agent/events?since&runId&limit` | The persisted audit trail in order (without `since`/`runId`: the recent in-memory buffer) |
| `GET /api/agent/runs/:id` | Run reconstruction: records, tool calls (with arguments), `changes` (transitions, evidence, proposals), `events` |
| `GET /api/proposals`, `GET /api/proposals/:id`, `POST /api/proposals/:id/decision` | §10 |

**Event schema:** every event has `type`, `at` (ISO time) and `seq`; run events also have `runId`, and record events `recordId`.

| Type | Extra fields |
|---|---|
| `run_started` | trigger, recordIds, providerMode, model |
| `records_claimed` | claimId, recordIds |
| `record_started` | — |
| `context_retrieved` | candidateIds, considered, chars |
| `model_request_started` | turn, estimatedInputTokens |
| `model_request` | turn, inputTokens, outputTokens, toolCalls, durationMs, finishReason |
| `model_request_failed` | turn, code, durationMs |
| `tool_call` | tool, kind, status (`succeeded`, `failed` or `denied`), code, durationMs, decision (writes only: ids, statuses, categories, relations, result ids) |
| `intention_created` | intentionId, status |
| `intention_updated` | intentionId, status, transitionId |
| `evidence_linked` | intentionId, evidenceIds |
| `task_created` | intentionId, taskId |
| `proposal_created` | intentionId, proposalId, toStatus |
| `coverage_reviewed` | status, items, issues, reviewRequests |
| `budget_updated` | used, remainingRunUsd, remainingTotalUsd |
| `record_finished` | status, reason |
| `run_finished` | status, outcome, stopReason, costUsd, tokens, durationMs, counts |
| `continuation_scheduled` | previousRunId, reason, pending |
| `processing_blocked` | reason |
| `budget_exhausted` | scope, totalBudgetUsd, remainingUsd |
| `control_changed` | mode, previousMode, reason, actor |
| `agent_enabled_changed` | enabled |
| `proposal_decided` | proposalId, intentionId, decision, actor, transitionId |

Events are emitted where the work happens; nothing is synthesized. They never contain record content, excerpts, titles or model text, and no chain-of-thought is requested or exposed. Decision summaries come from an allowlist of argument fields.

**SSE handling:**
- Replay and subscription happen synchronously, so no event falls between them.
- Ids are strictly increasing.
- The listener and heartbeat are removed on disconnect (tested: the listener count returns to 0).
- A reconnect with `Last-Event-ID` receives exactly the missed events, then live ones.

## 9. Audit trail
**Tables:**
- `agent_audit_events`: one row per event, with seq, time, type, run, record and a content-free payload; update and delete are blocked by triggers.
- From earlier phases: `agent_runs` (now with `stop_reason`), `agent_run_records` (coverage and candidate ids in `verification_json`), `tool_events` (full arguments and results; private and local), and the append-only `intention_transitions` and `evidence_links`.
- `change_proposals` (decided once).

**Two views, kept apart:**
- **Reconstruction:** `GET /api/agent/runs/:id` reconstructs what a run saw (records, candidates), decided (tool calls with arguments and results) and changed. That is a reconstruction of recorded actions, **not a deterministic replay**: a new model call with the same input can decide differently.
- **Private details:** the arguments in `tool_events` contain excerpts and stay in the local database. Sanitized public traces (`traces/examples/`) keep only event fields; the live trace files in `traces/private/` remain git-ignored.

## 10. Human approval implementation
**Scope:** a consequential change (completed, withdrawn or superseded) whose only evidence is an **unknown-reliability** record, such as one from the inbox or `POST /api/records`. These are exactly the changes Phase 4.6 made impossible to apply automatically.

**What the agent can do:**
- **Propose** a change (`propose_change`), which records a pending proposal and changes nothing else.
- Refused proposals:
  - high or medium reliability (`use_update_intention`);
  - low reliability;
  - drafts;
  - non-verbatim excerpts;
  - a stale expected status.
- A repeated proposal returns the pending one.
- There is **no agent tool** that decides, approves or confirms. Applying such a change directly with `update_intention` is still refused.

**What only the user can do:**
- **Decide**, through `POST /api/proposals/:id/decision` with `{"decision": "approve" | "reject", "note"?}`, over the guarded API.

**Approval re-validates every time:**
- the intention still has the proposed-from status;
- no newer transition has happened (a change that returned to the same status still counts as stale);
- the record and its verbatim excerpt exist;
- the lifecycle still allows the change.

If any check fails, the proposal is marked `stale` and the response is `409`. If all pass, it is applied with `actor: 'user'` and the cited evidence linked.

**Recorded:** who decided (`decided_by: 'user'`), when, the note and the resulting transition. A database trigger allows only one decision and keeps the proposal content immutable. The record's reliability is never changed.

**Not done:**
- proposals for creations or for other statuses;
- notifications;
- approval of external actions, which stay blocked.

## 11. Security verification
- **Tool surface** (13 tools): reads and writes touch only Loose Ends' database, and every write tool is `write_local`. There is no SQL, shell, filesystem, network, messaging, payment or deployment capability. External and irreversible tasks remain blocked, by policy and by database trigger.
- **Original records and evidence** remain immutable (triggers from earlier phases); proposals and audit rows can't be edited or deleted.
- **Control and decision endpoints** keep the loopback binding, the Host allowlist and the guards against cross-site requests, foreign Origins and non-JSON bodies. They use strict schemas, and reason codes are restricted to snake_case. All of this is tested.
- **Content-free events:** after a run with a distinctive secret string, the audit table, the event stream and the SSE output contain none of it (tested).
- **Prompt injection:** retrieved excerpts are labeled untrusted, and earlier injection tests still pass.
- **Repository:** no API keys, credentials, usernames or private paths in changed files (scanned). `.env` is still ignored and untracked, the development database was never opened (all runs used scratch databases), and no reserved dataset was run.

## 12. Test results
- **`npm run verify`:** type checks, **355 server tests** (313 before + 42 new) and **5 client tests** pass, and the production build passes.

| New file | Tests | Covers |
|---|---|---|
| `agent-reliability.test.ts` | 14 | Budget reserve with continuation, the repeat-release bound, the cost margin, no continuation after cancel, stop, exhausted total budget or provider error, no progress, the run limit per wake-up, overlapping drains and runs, crash recovery, idempotent re-processing after an interruption, pause release, persisted control |
| `agent-context.test.ts` | 9 | §5 |
| `agent-control.test.ts` | 10 | Gateway permission before writes, pause, a stop between the model answer and the tools, control API and guards, control without a configured agent, the append-only and content-free audit, SSE ordering, replay and cleanup, run reconstruction |
| `proposals.test.ts` | 9 | Proposing, refusals, the direct path still refused, no agent decision tool, approval, stale proposals (status changed; same status but newer transition), rejection, unauthorized and malformed decisions, deduplication |

**Mutation checks:** each safeguard was disabled in turn, then restored.

Caught by the tests (13):
- the gateway permission check;
- the run-budget reserve;
- the repeat-release bound;
- no continuation after cancel or stop;
- the progress check (a test was added for it);
- cancel pausing the agent;
- the emergency-stop acknowledgement;
- the pause before the next record;
- no acknowledgement after an abort;
- the proposal staleness check (a test was added for it);
- the proposal reliability gate;
- the open-condition retrieval weight;
- the context size bound.

Not caught (1):
- the SSE duplicate guard. It can't be reached through the current synchronous replay-then-subscribe path; it stays as defense in depth.

## 13. End-to-end integration results (MOCK provider, no AI reasoning)
The real server ran with `AGENT_PROVIDER=mock`, an isolated scratch database, the inbox watcher off and no API key.

**Scenario 1: normal processing.** I seeded one waiting intention ("book the ferry … if the grant comes through"), then sent `POST /api/records` with an email saying the grant was approved.
1. The record was stored (adapter `api`) and queued.
2. The agent woke automatically.
3. The SSE stream delivered 32 events in order (ids 1–32, strictly increasing): `run_started`, `records_claimed`, `record_started`, `context_retrieved`, a series of `model_request_started` / `model_request` / `budget_updated` / `tool_call` events, `coverage_reviewed`, `record_finished` and `run_finished`.
4. Context retrieval returned **1 candidate (the waiting intention)**, 630 characters.
5. The mock performed safe read tools: `list_new_records`, `read_record`, `search_intentions` and `verify_result`.
6. The record was `processed`, and the run `succeeded` / `completed` with `providerMode: mock`. As expected for the mock, nothing changed (0 transitions, 0 evidence). Its coverage was `missing`, because the mock doesn't submit coverage.
7. 32 audit rows were persisted, the stream contained no record content, and the server log had no errors.

**Scenario 2: interruption and recovery.**
1. **Emergency stop:** state `stopped` (`e2e_check`).
2. **Record delivered while stopped:** it stayed `pending`, and no run started.
3. **Server restart:** still `stopped`.
4. **Resume without acknowledgement:** `409`.
5. **Resume with acknowledgement:** `active`; the pending record was processed automatically with one attempt.
6. **Control history in the audit trail:** `active → stopped (e2e_check)`, `stopped → active`.

**Covered by the automated tests, not this run:** cancelling mid-run, which the instant mock can't show. The tests use hanging providers for it.

**Real-provider results: none in Phase 5.** No paid requests were made.

## 14. Remaining limitations
- **Semantic accuracy is unchanged and unmeasured.** Phase 4.8 generalization on dataset A (F1 0.77, final state 2/6, eligible task missed) is still the latest real result. Context retrieval targets the main failure (unlinked evidence), but its effect needs a real-model run.
- **Retrieval is lexical.** Paraphrases with no shared words, nicknames and other languages won't be found. Generic records with many shared words can surface noise, and the thresholds were set from reasoning, not measurement.
- **More tokens per record.** Candidates add up to ~4,000 characters (about 1,000 tokens) to every request of a conversation.
- **Budget reserve is a heuristic.** It uses the average of the records already worked on in the run; one unusually long record can still stop mid-conversation. That record is released (committed changes kept) and is bounded by the repeat rule.
- **Cancellation** can't undo commits, and the provider may still bill aborted requests.
- **Proposals** cover only unknown-reliability closing changes, with no notification.
- **Single local user, no authentication; single process.**
- **Estimated costs** ignore cached-input discounts; the 1.1 margin is a guard, not a reconciliation with provider billing.

## 15. Frontend integration requirements
- **Use the Vite proxy** (`/api` → `127.0.0.1:3001`, already configured). Requests are then same-origin, the Host check passes, and the `Origin` (`http://127.0.0.1:5173`) is in `CLIENT_ORIGINS`.
- **Mutations** must send `Content-Type: application/json` with a JSON body (`{}` when empty).
- **Live view:** `new EventSource('/api/agent/stream')`. The browser resends `Last-Event-ID` on reconnect automatically. Listen per `event:` type or with `onmessage`, and order by `seq`.
- **Status panel:** poll `GET /api/agent/status` (for example every 2–5 s) or update from events. Show `state` and `blockedReason`, the active run's counts, usage and current record, the queue, and the cumulative budget remaining.
- **Controls:**
  - pause: enabled when `state` is `running` or `idle`;
  - resume: enabled when `paused`, `stopped` or `blocked`; when `stopped`, require an explicit confirmation before sending `acknowledgeEmergencyStop: true`;
  - cancel: enabled while `activeRunId` is set;
  - emergency stop: always enabled.
- **Run history:** `GET /api/agent/runs` and `/:id`. Show `outcome` and `stopReason`, per-record results, tool calls and changes. Label tool arguments as private record content.
- **Proposals:** `GET /api/proposals?status=pending` and `/:id`, which include the intention and the record's reliability and adapter. Approve and reject through `POST …/decision`, and handle `409 stale_proposal`.
- **Mock runs:** label them clearly (`providerMode: "mock"`).

## 16. Git status
HEAD is `8592273`; Phase 5 is uncommitted.
- **Modified:**
  - docs and config: `.env.example`, `AGENT.md`, `README.md`, `SAFETY.md`;
  - `server/src/agent/{events,gateway,prompt,runtime,setup,tools,verify}.ts`;
  - `server/src/{app,index}.ts`, `server/src/config/env.ts`, `server/src/db/{ids,migrations/index}.ts`, `server/src/routes/agent.ts`;
  - tests: `server/tests/{agent-provider,agent-runtime,migrations}.test.ts`, `server/tests/support/agent-harness.ts`.
- **New:**
  - `server/src/agent/{context,control}.ts`, `server/src/db/migrations/0006_execution_control.sql`;
  - `server/src/routes/proposals.ts`, `server/src/services/proposals.ts`;
  - `server/tests/{agent-context,agent-control,agent-reliability,proposals}.test.ts`;
  - `PHASE_5_REPORT.md`; `HANDOFF.md` updated.

`.env` and the development database were not touched; scratch databases live outside the repository. Nothing is committed or pushed.

## 17. Recommended next steps
1. **Review, then commit** this phase as a checkpoint.
2. **One paid evaluation** (needs approval; about $0.50–1.00): the benchmark plus dataset A (`aiko-tanaka`), with retrieval on and `AGENT_MAX_TOKENS` at the default 250k. This shows whether candidates fix the unlinked-evidence failures and whether the budget reserve avoids partial batches. Keep the reserved sets for Phase 8.
3. **Monitoring UI** on the APIs in §15.
4. **Inbox-originated flows end to end** with proposals: an owner note dropped in the inbox, then a proposal, then user approval.
5. **Sponsor integrations and the final Phase 8 evaluation** on the reserved sets, as planned.
