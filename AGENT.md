# AGENT.md: Loose Ends

> "Not everything unfinished needs to be finished."

Loose Ends will be an autonomous agent that discovers forgotten commitments in a person's records (emails, notes, calendar entries, chats), tracks how those intentions evolve, and reconciles them with new evidence. Unlike a task manager, it does not assume that every intention should be completed.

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
  → per record: system prompt + focus record (untrusted data) → model ⇄ tools via the gateway (≤ 12 turns)
  → deterministic postconditions (verify.ts)
  → processed | failed (retried, ≤ 3 attempts) | released (no attempt spent)
  → agent_runs / agent_run_records / tool_events + content-free events
```

| File | Role |
|---|---|
| `runtime.ts` | Claim, per-record conversations, acknowledgement, run history, cancel and kill switch |
| `provider.ts`, `providers/openai.ts`, `providers/mock.ts` | Provider abstraction; OpenAI Chat Completions with function calling; scripted mocks (no reasoning) |
| `gateway.ts` | The only path from a model tool call to execution |
| `tools.ts` | The 11 tools |
| `trust-policy.ts` | Generic trust rules on cited evidence |
| `verify.ts` | Postconditions shared by the runtime and `verify_result` |
| `budget.ts` | Request, tool-call, token, cost and runtime limits |
| `staleness.ts` | Informational staleness |
| `prompt.ts` | Instructions (rules are also enforced in code) |
| `events.ts` | Live events and private JSONL traces |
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
| `update_intention` | write | Trust policy on each evidence item; lifecycle, chronology, ownership and excerpt rules (services/intentions.ts); open task resolved atomically on completed, withdrawn or superseded. **Moving to ready requires a next-action decision:** either `nextAction` (title, plus a supporting record that is linked to the intention, not low reliability, and contains the verbatim `supportExcerpt`), so the local next-step task is created in the same atomic change and deduplicated against any open one; or `noNextActionReason`, so no task is created and the reason is recorded |
| `create_followup_task` | write | Local only; justified by a record in this run already linked as evidence; at most one open task. `purpose: next_step` (the intended action) only for active, ready or conflicted intentions. While waiting, only `purpose: advance_prerequisite` with an unresolved `conditionId`; such tasks close automatically when the intention leaves waiting |
| `archive_followup_task` | write | Open local tasks only |
| `flag_uncertainty` | write | `contradicts` → conflicted (history kept) or `mentions` (no change) |
| `submit_coverage` | read | Coverage review (Phase 4.8). The model lists each item in the focus record with a verbatim excerpt, a category and how it was handled. The backend checks that a claimed handling is backed by evidence from this record (e.g. completion needs `completes`). Records nothing; issues go back to the model |
| `verify_result` | read | Runs the runtime's postconditions |

**Gateway order.** budget → allowlist → JSON → Zod schema → safety policy → (writes) cancellation and claim ownership → execute → `tool_events` row → event. Unknown tools are denied; invalid arguments return field paths. Four consecutive errors fail the record (`malformed_model_output`).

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
- `released`, with no attempt spent, for cancellation, budget, timeout, provider outage or a lost claim.

Mutations already committed when a record fails stay committed. Retries can't duplicate them because of the dedupe guards, the reuse of identical evidence, and the one-open-task rule.

**Coverage review (Phase 4.8).** Before a record is finished, the runtime asks the model to call `submit_coverage` if it hasn't, or to fix the items the backend flagged. It asks at most twice, within the existing turn, budget and cancellation limits. Coverage is recorded per record (`complete`, `incomplete` or `missing`) and never fails a record: it improves the odds that every item is handled, but semantic completeness can't be guaranteed. Turn it off with `AGENT_COVERAGE_REVIEW=false`.

**Owner.** Each request names the owner, from `AGENT_OWNER_NAME`/`AGENT_OWNER_EMAIL`, or else the demo dataset's manifest. Only the owner's own words create intentions.

**Limits** (per run, configurable; plus an optional cumulative `AGENT_TOTAL_BUDGET_USD` across all runs, with `AGENT_BUDGET_PRIOR_SPEND_USD` counting spend recorded in other databases): 80 model requests, 150 tool calls, 250k tokens, $0.50 estimated cost, 4 minutes, 24 turns per record, 4k output tokens per request.
- A request is refused **before** it is sent if the estimated input plus the maximum output would exceed the token or cost budget.
- Actual usage is recorded after each response.
- Transient provider errors are retried twice with backoff.
- Cancellation and the runtime limit use `AbortController`, which aborts in-flight requests.

**Staleness.** Days since `last_evidence_at`, against `AGENT_REVIEW_TIME` or the clock, reported in search and history results. It never changes state and never justifies a task.

### Phase 5: monitoring and cancellation

`index.ts` holds the runtime (`agent`) and its `events` bus:

| Interface | Use |
|---|---|
| `agent.events.subscribe(fn)` / `recent(n)` | `run_started`, `record_started`, `model_request`, `tool_call`, `record_finished`, `run_finished`, `agent_enabled_changed`. IDs, names, statuses, counts and tokens only; never record content or model text |
| `agent.cancel(runId?)` | Abort the active run: in-flight model request aborted, no further writes, unacknowledged records released |
| `agent.setEnabled(false)` | Kill switch: cancels the active run and refuses new ones |
| `agent.status()` | Enabled, provider mode, model, limits, active run |

Phase 5 should expose these as an SSE stream and protected `POST` endpoints, using the existing `mutationGuard`.

## Planned (not implemented)

- **Live monitoring and controls** (Phase 5): an SSE stream of agent events; cancel and kill-switch endpoints
- **Evaluation harness**: run the agent over the synthetic batches and score it against `evaluation/` (tests only; production code never reads it)
- **Real-model evaluation**: repeated runs to measure variance, and a fresh unseen set (the generalization set informed some Phase 4.6 fixes)
- **Approval workflow** before any external or irreversible action can be unblocked
- **Scheduled triggers**
- **Treg and Graphify**: external API access and codebase understanding (not started)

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
