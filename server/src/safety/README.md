# safety/

**Implemented:**
- `policy.ts`: local actions are allowed; external and irreversible actions are
  blocked in this phase (also enforced by database triggers on `tasks`).
- `content-scan.ts`: heuristic scan of committed fixtures and example traces.

**Planned:** approval workflow, prompt-injection handling, redaction of trace
and tool-event payloads, per-run limits. See `/SAFETY.md`.
