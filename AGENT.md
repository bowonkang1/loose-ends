# AGENT.md: Loose Ends

> "Not everything unfinished needs to be finished."

Loose Ends will be an autonomous agent that discovers forgotten commitments in a person's records (emails, notes, calendar entries, chats), tracks how those intentions evolve, and reconciles them with new evidence. Unlike a task manager, it does not assume that every intention should be completed.

**Status:** implemented and tested:
- the lifecycle, data model and the rules that govern state changes;
- record ingestion (synthetic batches, inbox watcher, API);
- the processing queue and the agent interface.

**The agent that reads records and proposes changes is not implemented.**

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

### Agent interface for Phase 4 (`server/src/agent/port.ts`)

`index.ts` creates `agentPort = createAgentPort(db, trigger)`. Phase 4 registers its runner with `agentPort.onRecordsQueued(runAgent)`. The trigger then calls `runAgent(reason)` after records are queued (inbox, API or demo):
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

## Planned (not implemented)

1. **Trigger** (implemented): the inbox watcher, the API and demo delivery queue records and wake the registered runner. Planned: create an `agent_runs` row per run; schedules
2. **Ingest** (implemented): adapters → `services/ingestion.ts` → `record_queue`
3. **Extract:** propose intentions with origin evidence (OpenAI SDK)
4. **Reconcile:** link evidence and propose transitions through `services/intentions.ts`, which enforces the rules above
5. **Gate:** every tool call is checked by `safety/policy.ts` and logged to `tool_events`
6. **Report:** progress streamed over SSE

The Treg (external API access) and Graphify (codebase understanding) integrations are planned but not started.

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
