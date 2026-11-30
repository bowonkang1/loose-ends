# AGENT.md: Loose Ends

> "Not everything unfinished needs to be finished."

Loose Ends is an autonomous agent that reconnects forgotten commitments, changed plans and conditional intentions in a person's records (emails, notes, calendar entries, chats) with new evidence, without turning every thought into a task. Unlike a task manager, it does not assume that every intention should be completed. It interprets recorded commitments and evidence, not private mental states.

**At a glance:**
- **Hackathon:** Agentware 2026, Life Admin track.
- **Model:** OpenAI `gpt-5.4-mini` (Chat Completions with function tools, `reasoning_effort=none`), or a labeled scripted mock with no AI reasoning.
- **How it starts:** new records (a synthetic batch, an inbox file, or `POST /api/records`) wake the agent automatically. One trigger drains the whole queue in bounded runs of 5 records, with no further human input.
- **Tools:** 13 allowlisted tools; local database actions only, with no network, email, payment or shell tool.
- **State:** SQLite, with an append-only audit trail.
- **Trust:** unknown-reliability closures go to the user as proposals.
- **Developer tooling only:** Graphify (see below).

**Status:** implemented and tested:
- the lifecycle, data model and the rules that govern state changes;
- record ingestion (synthetic batches, inbox watcher, API);
- the processing queue and the agent interface.

- the agent runtime that reads records and applies evidence-based changes.

It is covered by scripted-mock tests and small real-model trials (`gpt-5.4-mini`, initial–b02 of the benchmark):
- Phase 4.5: recall 4/12, precision 4/4.
- Phase 4.6 final run: recall 12/12, precision 12/15, all statuses and transitions correct, but no follow-up task created.
- Phase 4.7 (frozen code), benchmark: recall 12/12, precision 12/15, eligible task created.
- Phase 4.7 held-out set: recall 6/6, precision 6/6, eligible task created, 2 completions missed.

Results are stored in `evaluation/runs/`.

Single runs vary.

---

## Implemented

### Intention lifecycle (`server/src/agent/`)

| Status | Meaning |
|---|---|
| `active` | Intended, no unresolved prerequisites, not yet done |
| `waiting` | At least one prerequisite is not yet known to be met |
| `ready` | All prerequisites met; **the action itself is not done** |
| `completed` | Evidence shows the intended action was done |
| `postponed` | Deliberately deferred (`postponed_until` is optional) |
| `superseded` | Replaced by another intention (`superseded_by_intention_id` is required) |
| `withdrawn` | Consciously dropped |
| `unknown` | Not enough evidence to judge |
| `conflicted` | Evidence points in different directions |

**Conditional intentions.** "If the grant is approved, I'll hire an assistant" is stored as an intention plus a row in `intention_conditions`. A condition is `unknown`, `unmet`, `met` or `failed`; new conditions start `unknown`, not `unmet`. Satisfying a prerequisite (`condition_met` → `ready`) is kept separate from doing the action (`completes` → `completed`).

**Which evidence can justify which status** (agent transitions; `agent/lifecycle.ts`):

| Relation | May justify |
|---|---|
| `origin` | `active`, `waiting`, `unknown` (creation only) |
| `reaffirms` | `active`, `waiting` |
| `completes` | `completed`. Nothing else can justify `completed` |
| `postpones` / `supersedes` / `withdraws` | `postponed` / `superseded` / `withdrawn` |
| `contradicts` | `conflicted` |
| `condition_met` | `ready`. **Never `completed`** |
| `condition_unmet` | `waiting` |
| `condition_failed` | `unknown` (whether the person still intends it is a separate question) |
| `mentions` | **nothing**; it is recorded but never changes state |

**Rules enforced by `services/intentions.ts`:**
1. **Evidence is required for agent changes.** Every agent transition cites an evidence link (`transition.basedOn`). The database also checks this with a CHECK.
2. **Silence changes nothing.** No code path changes status because of elapsed time or missing evidence. Recording evidence on its own never changes status.
3. **Status must match the prerequisites:**
   - `waiting` needs an unresolved condition;
   - `ready` needs every condition met;
   - `active` is not allowed while any condition is unresolved.
4. **Conflicts are handled carefully:**
   - Chronology comes first: evidence older than what established the current state can't overwrite it.
   - When the timing is equal or unknown, the new source must be at least as reliable (`high` > `medium` > `low` > `unknown`). A user's own decision outranks any record on a tie.
   - Evidence that isn't allowed to overwrite can still be recorded, or mark the intention `conflicted` via a `contradicts` link.
   - `conflicted` requires other evidence, from a different record, on the **same** intention.
5. **Evidence must belong to the intention it's used for.** A condition cited as evidence must belong to the same intention, and a transition must cite that intention's own evidence. Both are enforced by composite foreign keys.
6. **Excerpts are checked against the source.** Each excerpt must occur in the cited record (ignoring whitespace differences). This proves the text was quoted, **not** that the claim it makes is true.
7. **Users** may change status without citing a record, but must give a reason.
8. **Changes are all-or-nothing.** Evidence, condition updates, the transition, the status update and task changes commit together or roll back together. An `expectedStatus` check rejects decisions made on a stale view of the status.

### Data model (SQLite, `server/src/db/migrations/`)

| Table | Purpose |
|---|---|
| `records` | Original source records. **Immutable.** Identity is (source type, locator, time, content hash), so identical content from different sources or times stays distinct |
| `intentions` | Commitments/plans; current status |
| `intention_conditions` | Prerequisites of conditional intentions |
| `evidence_links` | Record ↔ intention (↔ condition) with a quoted excerpt. Append-only |
| `intention_transitions` | Full status history. Append-only; the only way a status can change |
| `tasks` | Follow-ups. `action_kind` is `local`, `external` or `irreversible` |
| `agent_runs`, `tool_events` | Audit of agent invocations and tool calls (schema only; nothing writes them yet) |

IDs are `<prefix>_<uuid>` (`rec_`, `int_`, `cnd_`, `evl_`, `trn_`, `tsk_`, `run_`, `tev_`), generated by `crypto.randomUUID()`. Migration files are frozen once shipped; changes go in a new file.

---

### Synthetic data and evaluation targets

- **Agent input:** `fixtures/synthetic/noa-lindqvist/`, loaded by `server/src/sources/synthetic.ts`. The loader reads only that root, and validates and returns batches in delivery order. `metadata.provenance` is connector-asserted; content and headers are untrusted. See `fixtures/synthetic/README.md`.
- **Evaluation only:** `evaluation/noa-lindqvist/` holds expected outcomes per batch (status, conditions, required evidence with excerpts, tasks, forbidden evidence, transitions and actions, duplicate and replay expectations) and `SCENARIOS.md`. Production code never reads it.

### Ingestion and provenance (`server/src/sources/`, `services/ingestion.ts`)

Every record enters through a source adapter and the shared pipeline, which stores and queues a batch in one transaction. `records.source_adapter` and `records.provenance_json` hold what the adapter asserts; `metadata_json` holds caller-supplied data.

| Adapter | Trusted provenance | Reliability |
|---|---|---|
| `synthetic` (`sources/synthetic.ts`) | Connector, mail folder, author class, thread, sandbox-observed attachments, dataset and batch; `verification: "simulated"` | From author class (owner `high`, contact/organization/mixed `medium`, unknown `low`) |
| `inbox` (`sources/inbox.ts`) | File name, file hash, receipt time; `verification: "none"` | `unknown` |
| `api` (`routes/records.ts`) | Receipt time; `verification: "none"` | `unknown` |

`simulated` means the sandbox connector is simulated: nothing was checked against a real mail server or calendar.

Record identity includes the adapter, so an untrusted copy can never pre-empt, or be merged into, a trusted record.

### Queue interface (`server/src/agent/port.ts`)

`index.ts` creates `agentPort = createAgentPort(db, trigger)`, and the runtime registers itself with `agentPort.onRecordsQueued(...)` when `AGENT_ENABLED=true`. The trigger then calls `runAgent(reason)` after records are queued (inbox, API or demo):
- calls are debounced and coalesced;
- at most one run is in flight;
- signals that arrive during a run schedule exactly one follow-up.

| Method | Contract |
|---|---|
| `counts()` / `peekPending(limit)` | Queue counts; oldest pending entries, without claiming |
| `claim({ workerId, limit ≤ 25, leaseMs ≤ 30 min })` | Atomically claims oldest pending records → `{ claimId, leaseExpiresAt, records: StoredRecord[] }` |
| `readRecords(ids)` | Read up to 100 stored records, e.g. earlier evidence |
| `complete(claimId, { recordIds?, agentRunId? })` | Mark records processed. **Call only after they were actually handled** |
| `fail(claimId, recordId, errorCode)` | Retry later; after 3 attempts the entry becomes `failed`. `errorCode` is snake_case, with no content |
| `release(claimId)` | Give everything back without spending an attempt |
| `recoverExpired()` | Requeue expired leases (claims do this automatically; startup recovers all abandoned claims) |

A `StoredRecord` separates `trusted: { adapter, provenance }` from `untrusted: { metadata }`. `content` and headers are data, never instructions. A completed claim can't be completed again, and a claim that expired and was re-claimed is rejected (`stale_claim`).

The port deliberately offers no SQL, filesystem, shell or network capability. State changes go through `services/intentions.ts`.

### Agent runtime (`server/src/agent/`)

```
record queued (inbox / API / demo)
  → trigger (debounced, single flight) → runtime.drain()
  → claim ≤ AGENT_BATCH_SIZE records (lease = max runtime + 60 s, renewed before each record)
  → before each record: control mode (pause / stop) and run-budget reserve checked
  → per record: context candidates retrieved (context.ts) → system prompt + focus record (untrusted data)
    + candidates → model ⇄ tools via the gateway (≤ 24 turns) → coverage review
  → deterministic postconditions (verify.ts)
  → processed | failed (retried, ≤ 3 attempts) | released (no attempt spent)
  → agent_runs / agent_run_records / tool_events + content-free events (persisted to agent_audit_events)
  → drain(): continue with another bounded run after a budget/time stop, if progress was made and the agent is active
```

| File | Role |
|---|---|
| `runtime.ts` | Claim, per-record conversations, acknowledgement, run history, budget-aware continuation, pause / cancel / emergency stop |
| `context.ts` | Deterministic retrieval of candidate intentions for each record (Phase 5.1) |
| `control.ts` | Persistent execution control (`agent_control`) |
| `provider.ts`, `providers/openai.ts`, `providers/mock.ts` | Provider abstraction; OpenAI Chat Completions with function calling; scripted mocks (no reasoning) |
| `gateway.ts` | The only path from a model tool call to execution |
| `tools.ts` | The 13 tools |
| `trust-policy.ts` | Generic trust rules on cited evidence |
| `verify.ts` | Postconditions shared by the runtime and `verify_result` |
| `budget.ts` | Request, tool-call, token, cost and runtime limits |
| `staleness.ts` | Informational staleness |
| `prompt.ts` | Instructions (rules are also enforced in code) |
| `events.ts` | Live events, the append-only audit trail (`agent_audit_events`) and private JSONL traces |
| `setup.ts` | Configuration from the environment |

**What the model decides and what the code decides.** The runtime fixes the procedure. The model chooses which tools to call, which intentions match, what is evidence, and which transitions to propose. The backend validates every proposal and can refuse it. Nothing in production code depends on the synthetic dataset, record IDs or expected outcomes.

**Tools.** Reads touch only Loose Ends' own records and intentions. Writes touch only Loose Ends' own database. There is no SQL, shell, filesystem or network capability, and none can create an external action.

| Tool | Kind | Guards beyond schema validation |
|---|---|---|
| `list_new_records` | read | The current claim only |
| `read_record` | read | Content returned as `untrusted_content`; hash remembered for the unchanged-record check |
| `search_intentions` | read | Word match plus staleness; marks the conversation as searched |
| `get_intention_history` | read | — |
| `search_evidence` | read | Snippets labeled untrusted |
| `create_intention` | write | Phase 4.8 contract: `category` (future commitment, accepted request, concrete plan or conditional), `ownerRole`, `timing`, `establishedBy` (why this is a decision rather than a wish), verbatim owner excerpt. Refused: timing `already_done`; inconsistent category, role or timing; unexplained candidates from the last search (`whyNotExisting`); an excerpt from someone else's line in a chat. Also requires a prior search; origin can't be a low-reliability record or one the connector attributes to a contact or organization (an accepted request originates from the owner's acceptance); conditional ⇔ conditions; same origin and title is deduplicated |
| `update_intention` | write | Phase 5.6 rules: condition evidence (`condition_met`, `condition_unmet`, `condition_failed`) must declare `statedAs`, and only `reported_fact` can resolve a condition; a completed intention can't be reopened (only contradicted, to conflicted); `superseded` needs the cited record to also be evidence of the replacement intention; asking for the current status is refused with a hint (on a closed intention: create a new intention for a new commitment). Trust policy on each evidence item; lifecycle, chronology, ownership and excerpt rules (services/intentions.ts); open task resolved atomically on completed, withdrawn or superseded. **Moving to ready requires a next-action decision:** either `nextAction` (title, plus a supporting record that is linked to the intention, not low reliability, and contains the verbatim `supportExcerpt`), so the local next-step task is created in the same atomic change and deduplicated against any open one; or `noNextActionReason`, so no task is created and the reason is recorded |
| `create_followup_task` | write | Local only; justified by a record in this run already linked as evidence; at most one open task. `purpose: next_step` (the intended action) only for active, ready or conflicted intentions. While waiting, only `purpose: advance_prerequisite` with an unresolved `conditionId`; such tasks close automatically when the intention leaves waiting |
| `archive_followup_task` | write | Open local tasks only |
| `flag_uncertainty` | write | `contradicts` → conflicted (history kept) or `mentions` (no change) |
| `propose_change` | write | Phase 5.4. Records a pending, user-reviewable proposal (completed, withdrawn or superseded) when the only evidence is an **unknown**-reliability record. Refused for high/medium (use `update_intention`), low reliability and drafts; verbatim excerpt; expected status must match; duplicates return the pending one. Changes nothing else |
| `submit_coverage` | read | Coverage review (Phase 4.8). The model lists each item in the focus record with a verbatim excerpt, a category and how it was handled. The backend checks that a claimed handling is backed by evidence from this record (e.g. completion needs `completes`). Records nothing; issues go back to the model |
| `verify_result` | read | Runs the runtime's postconditions |

**Gateway order.** execution permission (cancelled / emergency stop: no call runs at all) → budget → allowlist → JSON → Zod schema → safety policy → (writes) execution permission again, cancellation and claim ownership, immediately before the write → execute → `tool_events` row → events (`tool_call` with a content-free decision summary, then `intention_created` / `intention_updated` / `evidence_linked` / `task_created` / `proposal_created` from the mutations actually made). Tools are synchronous, so nothing interleaves between the last check and the write's transaction. Unknown tools are denied; invalid arguments return field paths. Four consecutive errors fail the record (`malformed_model_output`).

**Trust policy (code).**
- A low-reliability record can only be cited as `mentions` or `contradicts`, and can't originate an intention.
- An unknown-reliability record (inbox or API input) can't be cited as `completes`, `withdraws` or `supersedes`.
- The service also refuses agent transitions to completed, withdrawn or superseded unless the cited record is high or medium reliability.
- A draft can only be cited as `mentions` or `reaffirms`.
- Intentions can't originate from contact- or organization-authored records.
- These rules use only adapter-asserted reliability and provenance.

**Postconditions (code, every record).**
- Reported mutations exist.
- Evidence written in the run has a real record containing the excerpt.
- Agent transitions cite evidence of the same intention.
- At most one open task per intention, and none on completed, withdrawn or superseded intentions.
- Conditions are consistent with the status.
- Every agent transition to ready ends with a next-step task or a recorded "no concrete next action" decision.
- Records read are unchanged.
- Created tasks are local.

**Acknowledgement.**
- `processed` only after a normal finish and passing postconditions.
- `failed` for turn limit, truncated output, repeated tool errors or failed verification (retried up to 3 attempts).
- `released`, with no attempt spent, for cancellation, pause, emergency stop, budget, timeout, provider outage or a lost claim. Nothing is acknowledged after the run was aborted.
- A record released mid-conversation for budget reasons twice is failed (`exceeds_run_budget`) on its next claim, without model requests, until its attempts run out.

Mutations already committed when a record fails stay committed. Retries can't duplicate them because of the dedupe guards, the reuse of identical evidence, and the one-open-task rule.

**Coverage review (Phase 4.8).** Before a record is finished, the runtime asks the model to call `submit_coverage` if it hasn't, or to fix the items the backend flagged. It asks at most twice, within the existing turn, budget and cancellation limits. Coverage is recorded per record (`complete`, `incomplete` or `missing`) and never fails a record: it improves the odds that every item is handled, but semantic completeness can't be guaranteed. Turn it off with `AGENT_COVERAGE_REVIEW=false`.

**Owner.** Each request names the owner, from `AGENT_OWNER_NAME`/`AGENT_OWNER_EMAIL`, or else the demo dataset's manifest. Only the owner's own words create intentions.

**Limits** (per run, configurable; plus an optional cumulative `AGENT_TOTAL_BUDGET_USD` across all runs, with `AGENT_BUDGET_PRIOR_SPEND_USD` counting spend recorded in other databases): 80 model requests, 150 tool calls, 250k tokens, $0.50 estimated cost, 4 minutes, 24 turns per record, 4k output tokens per request.
- A request is refused **before** it is sent if the estimated input plus the maximum output would exceed the token or cost budget.
- Actual usage is recorded after each response.
- Transient provider errors are retried twice with backoff.
- Cancellation and the runtime limit use `AbortController`, which aborts in-flight requests.

**Staleness.** Days since `last_evidence_at`, against `AGENT_REVIEW_TIME` or the clock, reported in search and history results. It never changes state and never justifies a task.

### Execution reliability (Phase 5.0)

- **Why Phase 4.8 stopped early.** The per-run token limit is shared by every record of a run. Each model request resends the whole conversation, so tokens per record grow roughly quadratically with turns. The coverage review adds 1–2 turns per record, and the last record of a 5-record batch ran out of budget mid-conversation.
- **Budget reserve.** After the first record of a run, the next record starts only if the remaining run budget (tokens, cost, requests, tool calls, time) covers the average of the records already worked on in this run. Otherwise the rest are released untouched (`stop_reason: run_budget_reserve`).
- **Bounded continuation.** `drain()` chains another bounded run when the stop was `run_budget_reserve`, `budget_exhausted` or `timed_out`, progress was made, records are pending, the cumulative budget allows a worst-case request, and the control mode is `active`. At most `AGENT_MAX_RUNS_PER_DRAIN` runs per wake-up (then `blocked: continuation_limit` until the next wake-up).
- **No continuation** after cancellation, pause, emergency stop, a provider or internal failure, a lost claim, no progress, or an exhausted cumulative budget; these set a visible `blockedReason` (or the paused/stopped control state).
- **Cumulative budget.** `AGENT_TOTAL_BUDGET_USD` minus (`AGENT_BUDGET_PRIOR_SPEND_USD` + recorded spend), with estimates multiplied by `AGENT_COST_SAFETY_MARGIN` (default 1.1) because estimates ignore provider-side differences (caching, rounding, price changes). No run starts if one worst-case request would not fit.
- **One at a time.** One drain and one run at a time per process; the trigger coalesces signals; claims are leased and checked before every write; claims left by a crashed process are recovered at startup.

### Context retrieval (Phase 5.1)

Before the model sees a record, `context.ts` retrieves up to `AGENT_CONTEXT_CANDIDATES` (default 6) existing intentions by deterministic overlap, within 4,000 characters:
- shared content words (generic stop words removed) with the intention's title and description (×2), its conditions (×3 if an open condition, else ×2) and its recent evidence excerpts (≤ 4);
- the same chat thread or email subject (+3) and the same people from author and headers, the owner excluded (+2);
- a threshold of 3, or 5 for completed, withdrawn and superseded intentions (so renewals and contradictions can still be checked).

Each candidate carries its id, title, status, conditions, the signals that matched, and at most two evidence excerpts (160 characters, labeled `untrusted_excerpt`). Candidates go into the focus message as `context_candidates`; a `context_retrieved` event records their ids. **They are suggestions:** nothing is linked, merged or changed because of them, `search_intentions` is still required before creation, and the model can search beyond them. No embeddings, vector store or second model.

### Execution control (Phase 5.2)

`agent_control` holds one row (`active` | `paused` | `stopped`, reason, actor, time) that survives restarts and is read before every run, before every record and (for `stopped`) before every tool call and write.

| Action | Effect |
|---|---|
| **Resume** (`POST /api/agent/control/resume`) | Back to `active`; clears the blocked reason; wakes the agent if records are pending. After an emergency stop it requires `{"acknowledgeEmergencyStop": true}` |
| **Pause** | No new runs. An active run finishes its current record, then releases the rest (`stop_reason: paused`) |
| **Cancel** | Aborts the active run (the in-flight model request is aborted through `AbortController`); no further tool call runs; unfinished records are released without spending attempts; the agent is paused (`reason: cancelled`) so it does not restart on its own |
| **Emergency stop** | Persists `stopped`; aborts the active run and its model request; every further tool call and write is refused; nothing runs until an acknowledged resume |
| Process shutdown | Aborts the active run without changing the control mode; released records continue after restart |

**Limits.** Cancellation never undoes committed transactions: a write that finished before the abort stays (and re-processing is idempotent). A synchronous write in progress completes; checks happen immediately before it. Aborting a provider request stops the client from waiting; the provider may still finish (and bill) the request.

### Monitoring and audit trail (Phase 5.3)

Every event is appended to `agent_audit_events` (append-only by trigger) and gets a strictly increasing `seq`, then is delivered live. Event types:

`run_started`, `records_claimed`, `record_started`, `context_retrieved`, `model_request_started`, `model_request` (usage, duration, finish reason), `model_request_failed`, `tool_call` (status, refusal code, duration, content-free decision summary for writes), `intention_created`, `intention_updated`, `evidence_linked`, `task_created`, `proposal_created`, `coverage_reviewed`, `budget_updated` (run usage, remaining run and total budget), `record_finished`, `run_finished` (outcome, stop reason, usage, duration, counts), `continuation_scheduled`, `processing_blocked`, `budget_exhausted`, `control_changed`, `agent_enabled_changed`, `proposal_decided`.

Events carry IDs, names, statuses, counts, durations and usage only: never record content, excerpts, titles or model text, and no chain-of-thought (none is requested). The full tool arguments (which include excerpts) stay in the private, local `tool_events` table.

**Reconstruction, not replay.** `GET /api/agent/runs/:id` combines the run, per-record results, every tool call with its arguments and results, the transitions, evidence and proposals the run wrote, and its audit events. That reconstructs what was decided and done; it cannot deterministically replay the model's (nondeterministic) choices.

### Human approval (Phase 5.4)

`propose_change` lets the agent ask for a consequential change it may not apply. Only the user decides, through `POST /api/proposals/:id/decision`: there is no agent tool that decides, approves or confirms. Approval re-validates the proposal (intention still in the proposed-from status with no newer transition, record and verbatim excerpt present, lifecycle still allows the change) and applies it as a `user` transition, linking the cited evidence. Otherwise it is marked `stale`. The record's reliability is never changed. Each proposal is decided once (database trigger).

## Planned (not implemented)

- **Monitoring UI** for the Phase 5 APIs
- **Semantic retrieval** beyond word overlap (embeddings), if real-model evaluation shows the deterministic candidates are not enough
- **Evaluation harness**: run the agent over the synthetic batches and score it against `evaluation/` (tests only; production code never reads it)
- **Real-model evaluation**: repeated runs to measure variance, and a fresh unseen set (the generalization set informed some Phase 4.6 fixes)
- **Approval workflow** before any external or irreversible action can be unblocked
- **Scheduled triggers**
- **Treg**: external API access (deferred). **Graphify** is used as offline developer tooling for codebase understanding (`scripts/graphify-architecture.sh`); not a runtime component

## Code map

```
server/src/
  agent/      lifecycle vocabulary and rules, agent port (implemented); reasoning loop (planned)
  config/     Zod-validated environment
  db/         connection, migration runner, frozen SQL migrations, ID generation
  lib/        PublicError, content-free error logging
  routes/     health, records, intentions/tasks, ingestion status, demo delivery
  services/   ingestion pipeline, queue, agent trigger, record reader, demo, intention changes
  safety/     action/tool policy, content scanner for committed fixtures
  tools/      ToolDefinition contract (no tools yet)
  triggers/   planned
  sources/    source adapters: synthetic (trusted, simulated), inbox watcher and external (untrusted)
server/tests/ regression tests; trap-pack/ is planned
fixtures/synthetic/  agent-visible synthetic records
evaluation/   evaluation-only expected outcomes and scenario docs
client/       placeholder status page (Vite + React + Tailwind)
```
