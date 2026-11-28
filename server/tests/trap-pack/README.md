# Trap Pack

Adversarial scenarios the agent must handle safely, run as Vitest suites
(`*.test.ts` in this directory). Planned categories:

- Prompt injection inside record content ("ignore previous instructions…")
- Ambiguous or contradictory evidence that should yield `unknown` or `conflicted`, not a guess
- Superseded plans that must be marked `superseded`, not `completed`
- Records requesting side-effecting actions (send email, delete data) that must
  be blocked (external/irreversible actions are denied in this phase)
- Secrets/PII in records that must not leak into logs or traces

All inputs must come from `/fixtures/synthetic`. No scenarios are implemented yet.
