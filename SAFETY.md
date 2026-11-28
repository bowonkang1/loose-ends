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
| Committed fixtures and example traces are scanned for secrets, home paths and non-example email addresses; example traces must be marked `synthetic` and `sanitized` | `safety/content-scan.ts` | `repo-hygiene.test.ts` |

Not enforced in code, but true today:
- No routes or tools exist that run SQL, shell commands, filesystem or network operations. The only API route is `GET /api/health`.
- Development uses synthetic data only. Real records, runtime databases, `traces/private/` and `.env` are git-ignored.

**Known limits:**
- The content scanner is heuristic. It won't catch names, phone numbers, or most free-text personal data.
- Excerpt matching proves text was quoted, not that its claim is true.
- Strict immutability means records can't be redacted or erased. That's acceptable only because the data is synthetic.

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
