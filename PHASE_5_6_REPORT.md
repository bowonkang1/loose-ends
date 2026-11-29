# Phase 5.6 Report: Focused Semantic Safety and Product Scope Refinement

## Summary
A small refinement on top of `2dfd429`, aimed at the general problems behind the Phase 5.5 failures:
- deadlines read as prerequisites;
- hesitation read as a condition being met;
- a replaced plan reaffirmed instead of superseded;
- a new commitment merged into a related, completed intention.

**What changed:**
- **Deterministic rules:** four new rules in `update_intention`.
- **Contract wording:** clarified `create_intention` and the system prompt.
- **Tests:** one new test file.
- **Docs:** the product positioning is updated.

There is no schema migration, no new tool, no new dependency and no change to context retrieval. **None of it has been validated with a real model**; the Phase 5.5 results remain the latest real results and are unchanged.

**Product positioning:** "An autonomous agent that reconnects forgotten commitments, changed plans, and conditional intentions with new evidence — without turning every thought into a task." Loose Ends interprets recorded commitments and evidence, not private mental states.

## Changes by refinement area
| Area | Deterministic (enforced in code) | Contract / prompt only (expected to help; unverified) |
|---|---|---|
| A. Deadlines vs prerequisites | Unchanged existing rule: a conditional intention needs stated conditions; nothing changes without cited evidence, so a passed date changes nothing | Prompt: a deadline is when to act; a prerequisite must happen first and might not; a known date that will simply arrive is timing unless the record calls it uncertain; a passing date never completes or satisfies anything. `create_intention.conditions` now states that dates are timing |
| B. Conservative interpretation | **New:** `condition_met`, `condition_unmet` and `condition_failed` evidence must declare `statedAs` (`reported_fact`, `expected_or_planned` or `uncertain_or_hesitant`); only `reported_fact` can resolve a condition (`condition_not_established`) | Prompt: hesitation or doubt means no new intention, no condition met, no task; when the newest owner evidence shows doubt about acting, use `noNextActionReason` instead of a task |
| C. Explicit replacement | **New:** `superseded` requires the cited record to also be evidence of the replacement intention (`replacement_not_evidenced`); the old intention and its history are kept | Prompt: supersession needs a record showing the old plan replaced; a record that drops or scraps a plan never reaffirms it |
| D. Identity and completed intentions | **New:** a completed intention can't be reopened by the agent; only a contradiction can move it, to conflicted (`completed_is_final`). **New:** a request for the current status is refused with a hint; on a closed intention the hint is to create a new intention for a new commitment | Prompt: related subject matter is not identity; a follow-up action is a new intention, especially next to a completed one; closed context candidates are never reopened |

**Unchanged:**
- deduplication of genuinely repeated commitments (same origin and title);
- the creation contract;
- the trust rules;
- the atomic ready-plus-task mechanism;
- context retrieval.

## Files modified
- **Code:**
  - `server/src/agent/tools.ts`: `statedAs` on evidence items, the four `update_intention` rules, the conditions description;
  - `server/src/agent/prompt.ts`: positioning and clarifications.
- **Tests:**
  - new: `server/tests/agent-semantic-safety.test.ts`;
  - `statedAs: 'reported_fact'` added to the condition evidence in the existing agent-tool tests: `server/tests/agent-{e2e,policy,ready,runtime}.test.ts`.
- **Docs:** `README.md`, `AGENT.md`, `SAFETY.md`, `HANDOFF.md`, this report.

## Tests
- **`npm run verify`:** 369 server tests (358 + 11 new) and 5 client tests pass; type checks and the production build pass.
- **What the new tests cover.** Each uses scripted mocks and generic records:
  - **Deterministic enforcement:**
    - a deadline plan creates an active intention, while a conditional without conditions is refused;
    - a passed deadline changes nothing;
    - condition evidence without `statedAs`, or declared as expected or uncertain, is refused, leaving the intention waiting, with no task and the condition still unknown;
    - an explicitly reported fulfilment becomes ready with one atomic local task;
    - a low-reliability "reported fact" is still refused;
    - supersession by a merely newer plan is refused, and allowed when the record originates the replacement (old history kept, the unrelated plan untouched);
    - a completed intention isn't reopened, and a distinct follow-up commitment is created alongside it;
    - contradiction still moves a completed intention to conflicted;
    - a repeated commitment is still deduplicated.
  - **Tool contract:** the `create_intention` specification tells the model that dates are timing; the `no_status_change` hint points to a new intention.
- **Mutation checks:** each of the 5 new code paths was disabled in turn (the `statedAs` requirement, the reported-fact gate, completed-is-final, the replacement-evidence check, the closed-intention hint). The new tests caught all 5.
- **What the tests don't show:** that a real model will choose `statedAs` honestly, recognize deadlines, or tell replacements from new plans. Mock tests are not evidence of language understanding.

## Safeguards preserved
Unchanged and still covered by the full suite:
- record immutability;
- excerpt validation;
- the reliability and trust rules;
- lifecycle checks;
- claims and leases;
- deduplication;
- atomic task creation;
- budgets;
- cancellation and the persistent emergency stop;
- proposals and human approval;
- the append-only audit trail;
- the block on external actions.

The agent stays autonomous for evidence-backed local actions; no blanket approval was added.

## Remaining risks
- **Self-declared `statedAs`.** It is the model's own classification. The rule forces an explicit choice and refuses the non-fact ones, but a model that mislabels hesitation as a fact passes.
- **Prompt-only refinements are probabilistic:** deadlines, hesitation, replacement and identity. Phase 5.5 already showed the prompt's deadline rule being ignored.
- **Completed-is-final also blocks reopening a completed intention when the owner really does repeat it.** The intended path is a new intention. If the evidence says the completion was wrong, the path is a contradiction (conflicted).
- **The replacement rule adds a step** when the replacement plan originated elsewhere: the model must first link the replacing record to it. This may produce more `replacement_not_evidenced` refusals, and supersessions not applied, in real runs.
- **The rules apply to the agent only.** User transitions through the service are unaffected.

## Deferred
- **A hard rule against dates as conditions.** A known date can be a genuine prerequisite, for example when sign-ups open, so keyword or date rules would be brittle. It stays prompt-level.
- **Detecting hesitation in text.** That would need semantic classification, either keywords or a second model, both out of scope.
- **Real-model validation** of these refinements. It needs approved budget; the reserved Phase 8 sets stay untouched.

## Readiness for Phase 6
Ready, from an implementation standpoint. The changes are small, tested and documented, and the architecture and APIs are unchanged. Whether the refinements improve semantic accuracy is unknown until a real-model run, which could happen before or during Phase 8.
