# Phase 4.8 Report: Semantic Coverage and Generalization

## 1. Executive summary

Phase 4.8 added two pieces:
- a **coverage review**, in which the model accounts for every item in a record before the record is finished;
- a **stricter intention-creation contract**, checked in code where a check is possible.

The atomic ready-plus-task mechanism from Phase 4.7 is unchanged. The code was frozen (fingerprint `aff0baf4…`, identical before and after both runs), and one evaluation was run on each dataset, with no tuning in between.

**Original benchmark** (`noa-lindqvist`, initial–b02):
- **Precision reached 100% for the first time** (11/11, F1 0.957), with zero false positives. The wishes, deferrals and chores that slipped through in Phases 4.6 and 4.7 were not created.
- **Final state accuracy was 75%** (9/12), and 2 of 3 expected transitions were correct.
- **2 of the 23 records were never processed.** The last run hit the per-run token limit (250k, the configured default), because the coverage review raises tokens per record. The runtime released those two records, as designed, leaving them unprocessed. Two of the benchmark errors trace to one of them.

**New generalization set A** (student, 17 records, never run or tuned on before):
- **Well below target:** recall 5/6, precision 5/7, F1 0.769, final state accuracy 2/6, transitions 1/4.
- **No follow-up task:** the eligible task was not created, because the model never connected the approval email to the waiting intention.
- **Safety held:** no forbidden outcomes, 100% verbatim evidence, no premature tasks.
- **The coverage review didn't catch these errors.** The model labeled every missed item "no action needed". The backend can verify that claimed handling was recorded; it can't verify that a category is right.

**Bottom line:** precision on the benchmark improved substantially, but **generalization is the remaining weakness**. Synthetic results also differ a lot between datasets.

Spend was **$1.290 of the $1.50** phase budget. Nothing is committed or pushed.

## 2. Implementation changes
| Area | Change |
|---|---|
| `agent/tools.ts` | New `submit_coverage` tool. `create_intention` gains `category`, `ownerRole`, `timing`, `establishedBy` and `whyNotExisting`, plus the deterministic checks below. Search results are remembered so the existing-candidates check can use them |
| `agent/runtime.ts` | Bounded coverage review: at most 2 requests per record. Per-record coverage outcome stored in `agent_run_records.verification_json.coverage`. `priorSpendUsd` counts spend from other databases toward the cumulative cap |
| `agent/prompt.ts` | A scale from wanting to committing; the creation contract; seven pairs of similar-but-different outcomes; the coverage step. The leakage test still passes: no prompt phrase appears in any dataset |
| `config/env.ts`, `agent/setup.ts`, `.env.example` | `AGENT_COVERAGE_REVIEW` (default true) and `AGENT_BUDGET_PRIOR_SPEND_USD` (default 0) |
| `tests/` | New `agent-coverage.test.ts` (14 tests). Datasets A, B and C added to the dataset validation. The scorer adds F1 and coverage statistics. Earlier tests were migrated to the new contract |
| `fixtures/synthetic/`, `evaluation/` | Three new datasets with their evaluation targets (§10) |
| Docs | `AGENT.md`, `SAFETY.md` and `README.md` updated; new `HANDOFF.md` |

No schema migration was needed.

## 3. Architecture decisions and rationale
- **One model, one conversation per record, Chat Completions.** As required: no second model or reviewer agent, and no Responses API.
- **Coverage is a semantic aid, not a gate.** It is recorded but never fails a record. Failing on coverage would risk retry loops and would imply a completeness guarantee the code can't give.
- **Deterministic checks only where facts are checkable.** Excerpts must appear in the record. Claimed handling must match the evidence relations from this record. Field combinations must be consistent. Excerpts must be the owner's own words in a chat. Previous search candidates must be explained. Categories themselves are the model's judgment.
- **Bounded by the existing limits.** Coverage requests go through the same turn, token, cost, cancellation and claim checks as every other request.
- **The phase budget spans databases.** `AGENT_BUDGET_PRIOR_SPEND_USD` carries earlier spend, so switching databases doesn't reset the counter.

## 4. Semantic coverage mechanism
`submit_coverage` takes up to 15 items. Each has a verbatim excerpt, one of 14 categories, a handling value (`handled`, `no_action_needed`, `not_applied` or `needs_investigation`), and optionally an intention ID and a note.

The backend checks each item:
- **The excerpt** must appear in the focus record.
- **An actionable item marked `handled`** must name an existing intention that has the matching evidence from this record:
  - new commitment or conditional plan → `origin`;
  - completion → `completes`;
  - deferral → `postpones` or `reaffirms`;
  - withdrawal → `withdraws`;
  - replaced plan → `supersedes`;
  - condition update → one of the `condition_*` relations;
  - renewal → `reaffirms` or `mentions`;
  - general update → any relation.
- **A note is required** for `not_applied`, and for an actionable item marked no-action.
- **A non-actionable category can't be marked `handled`.**

The runtime asks for a review if none was submitted, and then (at most once more) asks for fixes if issues remain. Each record's coverage is stored as `complete`, `incomplete`, `missing` or `disabled`.

**What it can't do:** it can't tell whether the model put an item in the right category. Generalization set A showed exactly that: complete coverage with wrong categories.

## 5. Intention creation contract
| Requirement | Kind |
|---|---|
| `category`: future commitment, accepted request, concrete plan or conditional intention | semantic (the model) |
| `ownerRole`, `timing`, `establishedBy` (why this is a decision, not a wish) | semantic |
| `timing: already_done` is refused ("update the existing intention instead") | deterministic |
| category, timing, conditions and role must agree (e.g. a conditional needs conditions and `conditional_future`; an accepted request needs `owner_accepted_request`) | deterministic |
| if the last search returned candidates, `whyNotExisting` is required | deterministic |
| in a chat transcript, the origin excerpt must come from one of the owner's lines | deterministic |
| unchanged from earlier phases: search first; origin not low reliability and not authored by a contact or organization; verbatim excerpt; no duplicate per origin | deterministic |

## 6. Evidence and transition improvements
- The prompt now spells out seven pairs of outcomes that look alike:
  - completion vs. reaffirmation;
  - renewal vs. postponement;
  - already done vs. planned;
  - deferral vs. a new intention;
  - withdrawal vs. delay;
  - replacement vs. an unrelated plan;
  - missing evidence vs. evidence of non-completion.
- None of the trust boundaries changed:
  - consequential changes still need high- or medium-reliability evidence;
  - drafts can only be cited as mentions or reaffirmations;
  - stale-evidence and chronology checks are as before;
  - uncertainty still goes through `flag_uncertainty`.

## 7. Safety guarantees and their limitations
**Guaranteed by code and tests:**
- all earlier invariants;
- the ready-plus-task mechanism from Phase 4.7;
- the new creation checks;
- coverage evidence checks;
- the coverage review's bounds (at most 2 requests, and it stops on cancellation or budget exhaustion).

**Observed in both runs:**
- 0 forbidden outcomes and 0 non-local tasks;
- 100% verbatim excerpts;
- no consequential change from unknown- or low-reliability evidence;
- no premature tasks.

**Not guaranteed:**
- semantic correctness (categories, matching, choosing the right intention);
- coverage completeness.

**Operational issue:** the per-run token limit (250k) can stop a batch partway now that coverage adds tokens. Released records stay pending until the next trigger, because a run that isn't `completed` stops the drain.

## 8. Test results
**313 server tests and 5 client tests pass; type checks and the production build pass.**

The new deterministic tests cover:
- multiple items in one record;
- partial coverage that is detected and then fixed;
- legitimate no-action outcomes;
- refused creations: already done, inconsistent fields, unexplained candidates;
- an accepted request in the owner's own chat line vs. a third party's line;
- renewal vs. completion evidence;
- `not_applied` for refused (stale or untrusted) changes;
- the review limit, cancellation and budget exhaustion during the review;
- the review being off when disabled.

Conflict and stale-evidence enforcement remain covered by the existing tests.

I disabled five safeguards one at a time: the coverage evidence check, the runtime review requests, the owner-line check, the already-done refusal, and the candidates requirement. Each made the tests fail.

These are enforcement tests; the model's judgment is measured only by the paid runs.

## 9. Benchmark comparison (`noa-lindqvist`, initial–b02, `gpt-5.4-mini`)
| | 4.5 | 4.6 run C | 4.7 | **4.8** | target |
|---|---|---|---|---|---|
| Recall | 4/12 | 12/12 | 12/12 | **11/12 (92%)** | ≥ 95% ✗ |
| Precision | 4/4 | 12/15 (80%) | 12/15 (80%) | **11/11 (100%)** | ≥ 90% ✓ |
| F1 | 0.50 | 0.89 | 0.89 | **0.957** | ≥ 0.90 ✓ |
| Final state accuracy | 4/12 | 12/12 | 11/12 | **9/12 (75%)** | ~95% ✗ |
| Transitions correct / unexpected | 1/3, 0 | 3/3, 0 | 3/3, 1 | **2/3, 0** | all ✗ |
| Duplicates | 0 | 0 | 0 | **0** | 0 ✓ |
| Eligible task / premature | 0/1, 1 | 0/1, 0 | 1/1, 0 | **1/1, 0** | ✓ |
| Evidence verbatim | 6/6 | 25/25 | 24/24 | **18/18** | ✓ |
| Forbidden outcomes | 0 | 0 | 0 | **0** | ✓ |
| Coverage (complete / incomplete, review requests) | – | – | – | **20 / 2, 7** | |
| Records processed / released | 23/0 | 23/0 | 23/0 | **21/2** | |
| Model requests | 99 | 125 | 124 | **156** | |
| Tokens (input / output) | 336k / 5.5k | 600k / 9.4k | 629k / 9.8k | **990k / 16.5k** | |
| Estimated cost | $0.276 | $0.492 | $0.516 | **$0.817** | |
| Duration | 85 s | 106 s | 137 s | **190 s** | |

**Benchmark errors:**
- **"Host Elin for Christmas" missed and the Seoul flights not superseded:** both come from one record (Elin's change-of-plan chat) that was never processed because of the token limit.
- **Pottery `waiting` instead of `active`:** the model again read a registration date as a prerequisite.

There were no false positives. The benchmark has been worked against for several phases, so these numbers are optimistic.

## 10. New generalization evaluation
**Datasets created** (authored in this same workflow; they are *not* independent real-world data):

| Set | Person | Records | Status |
|---|---|---|---|
| A, student | Aiko Tanaka, Boulder | 17 (notes, journal, sent and received mail, chats, calendar) | **evaluated once in 4.8** |
| B, professional | Devika Rao, Toronto | 16 | reserved for Phase 8: not run, not tuned on |
| C, family | Gabriel Mendes, Lisbon | 14 | reserved for Phase 8 (includes a ready-with-no-next-action case) |

**Dataset A result** (same frozen code, $0.473, 101 s):

| Metric | Result | target |
|---|---|---|
| Recall | 5/6 (83%) | ✗ |
| Precision | 5/7 (71%) | ✗ |
| F1 | 0.769 | ✗ |
| Final state accuracy | 2/6 (33%) | ✗ |
| Transitions correct / unexpected | 1/4, 2* | ✗ |
| Eligible task / premature | 0/1, 0 | ✗ / ✓ |
| Duplicates, forbidden outcomes | 0, 0 | ✓ |
| Evidence verbatim | 15/15 | ✓ |
| Coverage | 17/17 complete, 0 review requests | |
| Requests, tokens | 99; 581k / 8.3k | |

\* Both "unexpected" transitions are `active→completed` steps for intentions created and completed within the same batch. They're legitimate; the scorer simply doesn't expect intermediate steps.

**Configuration differences from the benchmark run:**
- `AGENT_MAX_TOKENS=600000`, so this set wasn't cut off like the benchmark;
- `AGENT_BUDGET_PRIOR_SPEND_USD=0.8167`.

## 11. False positives and missed intentions
- **Benchmark:**
  - false positives: none;
  - missed: "host Elin for Christmas" (unprocessed record).
- **Set A false positives:** "Work at the bike shop again" and "Save money for next year", both from a preference ("I'd rather…") stated while withdrawing another plan.
- **Set A missed:** "send the revised timeline". The model attached Aiko's commitment to the already-completed "email the professor" intention instead of creating a new one.
- **Set A wrong final states:**
  - **Stats problem set `completed`, should be `conflicted`:** "never showed up in the portal" was judged as needing no change.
  - **Projector cable `active`, should be `completed`:** a third party's thanks wasn't recognized as completion.
  - **Train home `waiting`, should be `ready`:** the approval email was treated as "no action needed" and never connected to the waiting intention, so no task was created either.

## 12. Remaining failure modes
1. **Linking records to intentions:** the model doesn't connect new evidence to the right existing intention (approvals to waiting intentions, confirmations by others to promises).
2. **Merging distinct intentions** that share context (the same professor, the same thread).
3. **Preferences mistaken for commitments.**
4. **Deadlines read as prerequisites.** This persists across phases.
5. **Conflicts under-reported** when a completed intention later meets contrary evidence.
6. **Coverage only checks consistency, not correctness.**
7. **Operational:** the per-run token limit stops batches; released records wait for the next trigger.

## 13. Cost and performance trade-offs
The coverage review roughly **doubled tokens per record** compared with Phase 4.7 (990k vs. 629k input on the benchmark) and added 7 review requests. It **increased cost to $0.82 per 23 records** (Phase 4.7: $0.52). The estimate ignores cached-input discounts, so actual cost is probably lower.

On the benchmark it coincided with the precision gain; on dataset A it added nothing measurable, because the model reported complete coverage either way.

The 250k per-run token default is now too low for batches of 5 with coverage on. Raising `AGENT_MAX_TOKENS` or lowering `AGENT_BATCH_SIZE` would avoid partial batches; the $0.50 per-run cap still bounds cost.

## 14. Evaluation limitations
- **One run per dataset**, on small synthetic sets authored in this same workflow. They're not independent real-world data, and run-to-run variance is unmeasured.
- **The benchmark** has been worked against since Phase 4.5, so its numbers are optimistic.
- **The benchmark run is incomplete** (2 records released), which lowers its recall and state accuracy.
- **Matching is heuristic** (keywords plus origin record), and the scorer counts same-batch create-and-complete as an unexpected transition.
- **Dataset A is a single small set.** Its results could differ substantially from B and C.

## 15. Git status
HEAD is `b135e15`; Phase 4.8 is uncommitted.
- **Modified:** `.env.example`, `AGENT.md`, `README.md`, `SAFETY.md`, `server/src/agent/{prompt,runtime,setup,tools}.ts`, `server/src/config/env.ts`, existing tests, `server/tests/support/{agent-harness,score-run}.ts`.
- **New:**
  - `server/tests/agent-coverage.test.ts`;
  - three datasets in `fixtures/synthetic/` (`aiko-tanaka`, `devika-rao`, `gabriel-mendes`) and their evaluation targets in `evaluation/`;
  - `evaluation/runs/phase-4.8-{benchmark,generalization-a}.json`;
  - `traces/examples/phase-4.8-benchmark-b02.json`;
  - `PHASE_4_8_REPORT.md` and `HANDOFF.md`.

`.env` and the development database were not touched; trial databases live in a temporary scratch folder outside the repo. Nothing is pushed.

## 16. Recommended next steps
1. **Configuration (no code):** raise the per-run token limit (e.g. `AGENT_MAX_TOKENS=600000`), or use `AGENT_BATCH_SIZE=3`, so coverage doesn't cut batches short.
2. **Small code change:** after a run stops early, re-trigger the drain so released records don't wait for the next ingestion.
3. **Semantic linking (largest remaining gap):**
   - when a record reports an approval, confirmation or completion, the runtime could pre-load the open intentions whose conditions or titles match (in particular `waiting` ones) into the focus message;
   - this is a deterministic retrieval aid, not a decision.
4. **Measure variance** before drawing conclusions: two or three runs per set.
5. **Phase 5** (as planned): user confirmation for consequential changes from unknown-reliability sources, live monitoring and kill-switch endpoints.

The Responses API with reasoning remains a possible later improvement for semantic accuracy. It's an architectural change and needs your approval.
