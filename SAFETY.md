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
| Committed fixtures and example traces are scanned for secrets, home paths and non-example email addresses; example traces must be marked `synthetic` and `sanitized` | `safety/content-scan.ts` | `repo-hygiene.test.ts` |

Not enforced in code, but true today:
- No route or agent capability runs SQL, shell commands, or arbitrary filesystem or network operations. The only write routes ingest records (`POST /api/records`) or deliver demo batches. The Phase 4 agent port exposes only the queue and read-only record access.
- Embedded instructions in records are never executed: nothing reads record content except to store it, and no agent exists yet.
- Development uses synthetic data only. Real records, runtime databases, `inbox/`, `traces/private/` and `.env` are git-ignored.

**Known limits:**
- The content scanner is heuristic. It won't catch names, phone numbers, or most free-text personal data.
- Excerpt matching proves text was quoted, not that its claim is true.
- Strict immutability means records can't be redacted or erased. That's acceptable only because the data is synthetic.
- Mutation protection allows requests with no `Origin` header (curl, local scripts). Any program running on this machine can call the API; there is no authentication.
- "Simulated" verification means fixture provenance is trusted because it is the project's own data, not because anything checked it against a real service.

## Planned (not implemented)

- An approval workflow that ties a human approval to the exact action payload, before any external or irreversible action is unblocked
- Prompt-injection handling for record content passed to the model (records are data, never instructions)
- Redaction of record content in traces and `tool_events` payloads
- Per-run limits on tool calls, tokens and wall-clock time
- A tool registry: every tool purpose-specific with a Zod input schema, and no generic SQL, shell, filesystem or network tools
- Trap Pack adversarial scenarios (`server/tests/trap-pack/`)
- A record redaction/erasure path, needed before any real personal data is used

## Reporting

Report suspected safety issues to the maintainers privately rather than in a public issue.
