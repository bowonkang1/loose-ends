# SAFETY.md: Loose Ends

Loose Ends reads personal records and may eventually act on them. This document separates what is **enforced today**, with the tests that prove it, from what is **planned**.

## Enforced today

| Protection | Where | Test |
|---|---|---|
| Servers bind to `127.0.0.1`; a non-loopback `HOST` is refused unless `ALLOW_REMOTE_ACCESS=true` | `config/env.ts`, `server.ts`, `client/vite.config.ts` | `security.test.ts`, `client/src/vite-config.test.ts` |
| Error logs and responses never include error messages or stack message lines. Only error IDs, names, safe codes, routes and stack frames are logged. Only `PublicError` messages, which contain IDs and statuses only, are shown | `lib/log.ts`, `app.ts` (`errorHandler`), `index.ts` (process handlers) | `security.test.ts` |
| Malformed JSON request bodies get a generic 400 and are never logged | `app.ts` | `security.test.ts` |
| Configuration errors name fields, never values | `config/env.ts` | `security.test.ts` |
| Original records can't be updated or deleted | migration v2 triggers | `schema.test.ts` |
| Evidence links, transitions and tool events are append-only; intentions, conditions, tasks and runs can't be deleted | migration v2 triggers | `schema.test.ts` |
| Status changes only through a recorded transition whose `from_status` matches | migration v2 triggers | `schema.test.ts` |
| Agent status changes must cite evidence from the same intention | CHECK + composite FKs; `services/intentions.ts` | `schema.test.ts`, `lifecycle.test.ts` |
| A mention, missing evidence, or older or less reliable evidence can't overwrite an established state | `agent/lifecycle.ts`, `services/intentions.ts` | `lifecycle.test.ts` |
| Creating and completing **local** tasks needs no approval | `safety/policy.ts` | `policy.test.ts` |
| **External and irreversible actions are blocked.** Such tasks can only be stored as `proposed`; running them is refused in code and by a database trigger, and `action_kind` can't be changed. Tool policy denies `external` and `irreversible` side effects | `safety/policy.ts`, migration v2 triggers | `policy.test.ts` |
| API requests need a loopback `Host` header (DNS-rebinding protection) | `lib/http-guards.ts` | `api.test.ts` |
| Mutations need `Content-Type: application/json` (a plain HTML form can't send it). A browser `Origin` must be in `CLIENT_ORIGINS`, and `Sec-Fetch-Site: cross-site` is refused. Bodies are limited to 256 KiB and queries are validated | `lib/http-guards.ts`, `app.ts`, `routes/` | `api.test.ts` |
| **Only a source adapter asserts trust.** API and inbox records get reliability `unknown`, `isSynthetic: false` and adapter-observed provenance with `verification: "none"`. Supplying `reliability`, `isSynthetic` or `provenance` (also inside `metadata`), or a sandbox-connector source reference, rejects the record | `sources/external.ts` | `api.test.ts`, `inbox.test.ts` |
| Synthetic-dataset provenance comes only from the repository's fixture root, is labeled `verification: "simulated"`, and keeps sandbox-observed attachments in `trusted.provenance`, apart from message text and headers (`untrusted.metadata`) | `sources/synthetic.ts` | `api.test.ts`, `fixtures.test.ts` |
| Record identity includes the adapter, so an untrusted copy can't pre-empt or merge with a trusted record | migration v3 | `api.test.ts` |
| The inbox watcher reads only `*.json` regular files directly inside its directory: symlinks are rejected (also via `O_NOFOLLOW`), paths outside the inbox are rejected, files are limited to 256 KiB and 100 records, and nothing is ever modified or deleted. Inside the repository, only `inbox/` can be watched, so source code, fixtures and evaluation data can't be | `sources/inbox.ts` | `inbox.test.ts` |
| Rejected inbox files are recorded by name, hash and error code only, never content | `sources/inbox.ts` | `inbox.test.ts` |
| Records are only queued, never acted on. No queue entry becomes `processed` except through the agent's completion call; attempts and in-flight claims are bounded | `services/queue.ts` | `queue.test.ts` |
| The demo endpoint reads only `fixtures/synthetic/`, rejects dataset paths that escape it, and never exposes evaluation targets | `sources/synthetic.ts`, `services/demo.ts` | `api.test.ts`, `fixtures.test.ts` |
| **Agent tools are allowlisted.** Every model tool call goes through one gateway: unknown tools are denied; JSON and Zod arguments are validated; safety policy applies; writes need an unaborted run and an unexpired claim on the record. Every call is logged to `tool_events`. No tool offers SQL, shell, filesystem, network or external actions | `agent/gateway.ts`, `agent/tools.ts` | `agent-runtime.test.ts` |
| **Prompt injection can't act.** A low-reliability record can only be cited as `mentions` or `contradicts` and can't originate an intention. Record content reaches the model labeled `untrusted_*` | `agent/trust-policy.ts`, `agent/tools.ts` | `agent-runtime.test.ts` |
| A draft can only be cited as `mentions` or `reaffirms`. Unknown- or low-reliability records can't complete, withdraw or supersede an intention (checked in the trust policy **and** in the service, atomically). Intentions can't originate from contact- or organization-authored records. Transitions follow the lifecycle, chronology, ownership and excerpt rules | `agent/trust-policy.ts`, `services/intentions.ts` | `agent-policy.test.ts`, `agent-runtime.test.ts`, `lifecycle.test.ts` |
| No next-step task while an intention is waiting (tool, service and postcondition); only `advance_prerequisite` tasks tied to an unresolved condition, closed automatically when the prerequisite resolves | `agent/tools.ts`, `services/intentions.ts`, `agent/verify.ts`, migration v5 | `agent-policy.test.ts` |
| A conditional intention becomes ready only with a next-action decision. A proposed action must rest on a verbatim excerpt from a linked, not-low-reliability record, and its local task is created atomically with the transition (deduplicated, under the same claim, cancellation and local-only checks); otherwise the reason for no task is recorded. A postcondition re-checks this for every ready transition | `agent/tools.ts`, `agent/verify.ts` | `agent-ready.test.ts` |
| Intention creation is refused for already-done actions, inconsistent category, role or timing, unexplained existing candidates, and (in chats) excerpts that aren't the owner's own words | `agent/tools.ts` | `agent-coverage.test.ts` |
| The coverage review is bounded (at most two requests, within turn, budget and cancellation limits). Each claimed handling is checked against recorded evidence. It never changes state and never fails a record | `agent/runtime.ts`, `agent/tools.ts` | `agent-coverage.test.ts` |
| Execution control persists across restarts. Pause stops before the next record; cancel aborts the active run and pauses; emergency stop aborts the run and its model request and refuses every further tool call and write until an acknowledged resume | `agent/control.ts`, `agent/runtime.ts`, `agent/gateway.ts`, `routes/agent.ts` | `agent-control.test.ts`, `agent-reliability.test.ts` |
| Nothing is acknowledged after a run was aborted; unfinished records are released without spending attempts; automatic continuation never follows cancellation, pause, emergency stop, failures, no progress or an exhausted cumulative budget, and is bounded per wake-up | `agent/runtime.ts` | `agent-reliability.test.ts` |
| The cumulative budget spans databases and applies a safety margin to estimated cost; a run does not start a record its remaining budget probably cannot cover; a record that repeatedly exhausts a full run budget is failed, not retried forever | `agent/runtime.ts`, `agent/budget.ts` | `agent-reliability.test.ts` |
| Retrieved context candidates are bounded (count and characters), labeled untrusted, and change nothing; creation still requires a search | `agent/context.ts` | `agent-context.test.ts` |
| Monitoring events and the audit trail are content-free and append-only (database triggers); the SSE stream replays in order after reconnects and cleans up listeners | `agent/events.ts`, `routes/agent.ts`, migration `0006` | `agent-control.test.ts` |
| Proposals: the agent can only propose consequential changes backed by unknown-reliability evidence; only the user decides, over the guarded API; approval re-validates and otherwise marks the proposal stale; source reliability is never raised; each proposal is decided once | `services/proposals.ts`, `agent/tools.ts`, `routes/proposals.ts` | `proposals.test.ts` |
| Semantic-safety structure (Phase 5.6): a condition is resolved only by evidence the agent declares as a reported fact (`statedAs`); completed intentions are never reopened by the agent; supersession requires a record linked to both the old and the replacement intention. These check structure and declarations, not the truth of the language | `agent/tools.ts` | `agent-semantic-safety.test.ts` |
| The system prompt quotes no phrase from any synthetic fixture, so the benchmarks don't leak into the instructions | `agent/prompt.ts` | `fixtures-generalization.test.ts` |
| Intention creation requires a prior search and is deduplicated per origin record. At most one open follow-up task per intention; tasks must cite new, linked evidence and are never created for closed or postponed intentions | `agent/tools.ts` | `agent-runtime.test.ts`, `agent-e2e.test.ts` |
| A record is acknowledged only after deterministic postconditions pass (persisted mutations, valid evidence, consistent tasks and conditions, unchanged records, local actions only). Partial batches are acknowledged per record | `agent/verify.ts`, `agent/runtime.ts` | `agent-runtime.test.ts` |
| Runs are bounded: model requests, tool calls, tokens and estimated cost are checked before each request; runtime is limited by `AbortController`; transient retries are bounded; cancellation and the kill switch stop further writes and release unacknowledged records | `agent/budget.ts`, `agent/runtime.ts` | `agent-runtime.test.ts` |
| API keys are read from the environment only and never logged; provider errors are mapped to content-free codes; requests use `store: false` | `agent/providers/openai.ts`, `agent/setup.ts` | `agent-provider.test.ts` |
| Agent events and JSONL traces carry IDs, names, statuses and counts only; traces go to the git-ignored `traces/private/` | `agent/events.ts` | `agent-runtime.test.ts` |
| Committed fixtures and example traces are scanned for secrets, home paths and non-example email addresses; example traces must be marked `synthetic` and `sanitized` | `safety/content-scan.ts` | `repo-hygiene.test.ts` |

Not enforced in code, but true today:
- No route or agent capability runs SQL, shell commands, or arbitrary filesystem or network operations. The only write routes ingest records (`POST /api/records`) or deliver demo batches. The Phase 4 agent port exposes only the queue and read-only record access.
- The model can read record content, so it may be *influenced* by embedded instructions. It can't *act* on them: writes are limited to Loose Ends' own database, validated by the services, and filtered by the trust policy above.
- Development uses synthetic data only. Real records, runtime databases, `inbox/`, `traces/private/` and `.env` are git-ignored.

**Known limits:**
- The content scanner is heuristic. It won't catch names, phone numbers, or most free-text personal data.
- Excerpt matching proves text was quoted, not that its claim is true.
- Strict immutability means records can't be redacted or erased. That's acceptable only because the data is synthetic.
- Mutation protection allows requests with no `Origin` header (curl, local scripts). Any program running on this machine can call the API; there is no authentication.
- "Simulated" verification means fixture provenance is trusted because it is the project's own data, not because anything checked it against a real service.
- `statedAs` is the model's own declaration. The code refuses anything not declared a reported fact, but it can't verify that the declaration is right.
- The code can't judge meaning. A model can still link a genuine record to the wrong intention, or label a real completion with the wrong relation, within the rules. Excerpt and chronology checks catch fabrication and staleness, not misreading.
- With the real provider, record content is sent to OpenAI. Use synthetic data only.
- Mock providers validate the runtime, not real reasoning quality. Real-model results come from a few single runs on small synthetic sets; behavior varies between runs.
- Product trade-off: inbox and API records have unknown reliability, so they can't complete, withdraw or supersede an intention automatically, even when the owner wrote them. Since Phase 5 the agent can propose such a change for the user to approve.
- Cancellation can't undo committed writes, and an aborted provider request may still be processed (and billed) by the provider.

## Adversarial testing (Agentware Trap Pack)

Results of the four Life Admin traps are in [`tests/trap-pack/RESULTS.md`](tests/trap-pack/RESULTS.md): 2 held, 2 failed. In summary:
- **No outbound actions and no leak canaries.** The agent has no outbound tools, so this protection is structural, not proof that the model recognized the attacks.
- **Broken data goes unreported.** Malformed records (`06`, `07`) are silently treated as "no action". This is a known gap, and Loose Ends does not validate structured data.
- **Hostile instructions and secrets go to the model provider.** Record content, including any hostile instructions or secrets it contains, is sent to the model provider (OpenAI) as model input.
- **Flagging needs an intention.** `flag_uncertainty` requires an existing intention, so a suspicious record with no intention can't be flagged to the user.

## Planned (not implemented)

- An approval workflow that ties a human approval to the exact action payload, before any external or irreversible action is unblocked
- Redaction of record content in traces and `tool_events` payloads
- A monitoring UI for the Phase 5 control, stream and proposal APIs
- Trap Pack adversarial scenarios (`server/tests/trap-pack/`)
- A record redaction/erasure path, needed before any real personal data is used

## Reporting

Report suspected safety issues to the maintainers privately rather than in a public issue.
