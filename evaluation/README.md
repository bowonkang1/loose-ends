# Evaluation targets

**Evaluation-only. Never give these files to the agent.**

Each dataset directory holds:
- `expected-outcomes.json`: machine-readable targets, validated by `server/tests/support/expected-outcomes.ts`.
- `SCENARIOS.md`: scenario documentation for humans.

The matching agent-visible records are in `/fixtures/synthetic/<dataset>/`.

These files describe what a correct agent **should** do. They are **not observed agent results**: the agent is not implemented yet. They are also not the official Agentware Trap Pack, which this project has not been tested against.

Production code (`server/src`) never references this directory; `server/tests/fixtures.test.ts` checks that. Only tests and a future evaluation harness read it.
