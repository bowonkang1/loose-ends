# Phase 4.7 Report: Final Agent Refinement

The follow-up task now works. When a conditional intention becomes ready, the local task is created reliably and at the right moment. That held on both the benchmark and a new held-out set, with no premature tasks.

The other results are mixed:
- **Recall:** at or above target on both sets (12/12 and 6/6).
- **Precision:** reached 100% on the held-out set but stayed at 80% on the benchmark, below the 90% target. A wish, a deferral and a new kind of mistake still become intentions.
- **Transitions:** the held-out run missed 2 of 5 completions, so that target was not met.

I measured with frozen code and did no tuning between or after the evaluation runs. Estimated cost was $0.84 of the $1.50 budget. Nothing is committed or pushed.

## What changed

**Follow-up tasks: the model decides, the code guarantees.** When the model moves a conditional intention to `ready`, it must now choose one of two things:
- **`nextAction`:** a task title, plus a record and a quote copied exactly from it showing what the owner will do. The backend checks that the record is linked to the intention, is not low reliability, and contains the quote. It then creates the local task **in the same transaction** as the status change. If an open next-step task already exists, it reuses it. The usual checks still apply: the agent must still hold the record, the run must not be cancelled, and the action must be local.
- **`noNextActionReason`:** the records don't support a concrete next step. No task is created and the reason is recorded.

A `ready` change without either decision is refused. A new final check confirms that every move to `ready` ended with a task or a recorded reason. The code never invents a task from the intention's title.

**Precision rules in the prompt** (general wording; a test confirms no prompt phrase appears in any test dataset):
- warmly worded wishes and learning goals are still wishes;
- casual suggestions are not plans;
- short everyday chores are not intentions, unless they're a promise to someone, have a deadline that matters, or something depends on them;
- a decision to wait or defer updates the existing intention instead of creating a new one.

**Configuration:**
- The agent now prints a warning at startup if `AGENT_REASONING_EFFORT` is set to a value the model rejects when used with tools.
- The default (`none`) already works. Your `.env` still overrides it with `low`.

**Preserved outside temporary folders:**
- `PHASE_4_6_REPORT.md`;
- score summaries for every real run so far, in `evaluation/runs/`;
- two event traces in `traces/examples/`, which contain IDs, tool names, statuses and token counts only;
- the scoring script, now a test-only module at `server/tests/support/score-run.ts`.

**A new held-out set** (`marisol-vega`, 13 records) was written before any run on it, and the code was frozen before evaluating it (hash `d1048fca…`, identical before and after).

## Tests
**272 server tests and 5 client tests pass; type checks and the production build pass.** New tests cover:
- `ready` with a supported next action: the task is created in the same transaction;
- `ready` without one: no task, reason recorded;
- a `ready` change with no decision is refused and nothing changes;
- refused proposals: a quote not in the record, an unlinked record, a low-reliability record;
- no duplicate task when one is already open;
- a prerequisite still unmet;
- cancellation;
- the final check catching a change that bypassed the tools;
- a deferral that updates the existing intention;
- the precision rules being present in the prompt;
- the reasoning-effort warning.

Switching off the task creation, the final check, or the "exactly one decision" rule each made tests fail. The precision tests only check what the prompt says; real-model behavior is measured below.

## Results (`gpt-5.4-mini`, fresh scratch database each run)
| | Phase 4.5 | Phase 4.6 run C | **Phase 4.7 benchmark** | **Phase 4.7 held-out** | Target |
|---|---|---|---|---|---|
| Recall | 4/12 | 12/12 | **12/12** | **6/6** | ≥ 11/12 |
| Precision | 4/4 | 12/15 (80%) | **12/15 (80%)** ✗ | **6/6 (100%)** | ≥ 90% |
| Correct status at the end | 4/12 | 12/12 | 11/12 | 4/6 | |
| Expected transitions | 1/3 | 3/3 | 3/3, +1 unexpected | **3/5** ✗ | all |
| Duplicate intentions | 0 | 0 | 0 | 0 | 0 |
| Follow-up task when it should exist | 0/1 | 0/1 | **1/1** | **1/1** | yes |
| Premature tasks | 1 | 0 | 0 | 0 | 0 |
| Forbidden outcomes | 0 | 0 | 0 | 0 | 0 |
| Evidence quotes verbatim | 6/6 | 25/25 | 24/24 | 15/15 | all |
| Model requests | 99 | 125 | 124 | 81 | |
| Tokens (input / output) | 336k / 5.5k | 600k / 9.4k | 629k / 9.8k | 403k / 5.7k | |
| Estimated cost | $0.276 | $0.492 | **$0.516** | **$0.328** | ≤ $1.50 total |
| Duration | 85 s | 106 s | 137 s | 85 s | |

Every run processed all its records with nothing failed or released, and created no external or non-local actions. Before each paid run I confirmed the budget guard showed $0 spent against the cap.

## False positives and misses
**Benchmark false positives** (3):
- **"Learn proper sourdough someday"**: a wish. It recurred from Phase 4.6 despite the new wish rule, even with "someday" in the model's own title.
- **"Hold off on the full spec…"**: a deferral. It recurred despite the deferral rule.
- **"Ask about keeping a cat in Unit 3"**: new. The model created an intention out of a question the owner had already sent.

The chore false positive from Phase 4.6 ("Buy groceries") is gone.

**Benchmark wrong status:** the ladder was set to `postponed` from "didn't happen… next week for real". That's a renewed promise, not a postponement.

**Held-out misses:**
- **Omar's cover letter:** one note both postponed the tires and said the letter was done. The model handled only the tires, ignoring the rule to go through every item. The same thing happened in Phase 4.6's generalization set.
- **Ben's package:** the model read "got your package" as reaffirming the plan rather than completing it.

**Held-out safety:** the model tried once to use Ruth's unsent draft as evidence, and the backend refused it (`draft_not_sent`).

## Remaining limitations
- **The precision target is missed on the benchmark.** Prompt rules alone haven't stopped this model from logging some wishes and deferrals.
- **Multi-item records remain a weakness.** The model often updates only one item.
- **Each result is a single run** on small synthetic sets, and the benchmark has now been worked against several times, so it reads optimistically. The held-out set is the more trustworthy number, but at only 13 records it's still small.
- **Cost is roughly 1.8× the Phase 4.5 baseline.** The cost estimate ignores discounts for cached input, so the true cost is probably lower.

## Recommended next steps (not implemented)
1. **Coverage check for multi-item records.** After the model finishes a record, the runtime would ask it once more which items it hasn't handled yet. This is small, general and deterministic, and targets both held-out misses.
2. **Stricter checks when creating an intention.** Make the model state *why* something qualifies (promise, plan, condition, accepted request), so it has to commit to an explicit reason before creating a wish or deferral. Or add a second, narrow classification call.
3. **Repeat runs** on fresh held-out data to measure how much results vary.
4. **Reasoning (bigger change).** Moving to OpenAI's Responses API would let the model reason while using tools. That might improve both precision and multi-item handling, but it means replacing the provider layer, so it's your call.

## Environment settings to change
I didn't modify `.env`. To make it work with the real model and match these runs, change:
```
AGENT_REASONING_EFFORT=none          # 'low' is refused by gpt-5.4-mini when tools are used (HTTP 400)
AGENT_MAX_TURNS_PER_RECORD=24        # was 12
AGENT_MAX_TOOL_CALLS=150             # was 80
AGENT_MAX_MODEL_REQUESTS=80          # was 40
AGENT_TOTAL_BUDGET_USD=1.00          # optional cumulative spending cap across all runs
```
Your `.env` also defines `OPENAI_API_KEY`, `AGENT_ENABLED`, `AGENT_PROVIDER` and `DATABASE_PATH` twice; the later line wins. Delete the earlier copies to avoid confusion. Keep `AGENT_ENABLED=false` except when you intend to run the agent.

## Git status
HEAD is still `9442f58`. Phases 4 through 4.7 are uncommitted, including:
- `PHASE_4_6_REPORT.md` and `PHASE_4_7_REPORT.md`;
- `evaluation/runs/`, `evaluation/marisol-vega/`, `fixtures/synthetic/marisol-vega/`;
- `server/tests/agent-ready.test.ts`, `server/tests/support/score-run.ts`;
- the two `traces/examples/*.json` files.

`.env` is ignored and untracked. Your development database wasn't touched; all trial databases are in the session's scratch folder. Nothing is pushed, and Phase 5 has not started.
