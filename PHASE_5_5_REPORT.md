# Phase 5.5 Report: Real-Model Reliability and Context Retrieval Validation

## 1. Executive summary
One real-model run per dataset measured the Phase 5 mechanisms. The code was frozen at fingerprint `750b3ff2…`, identical before and after both runs, and was not changed in between.

**Benchmark (`noa-lindqvist`, initial–b02):**
- **The incomplete processing seen in Phase 4.8 is resolved.** All 23 records were processed under the default 250k per-run token limit, without manual intervention. The run-budget reserve stopped 3 runs before they started a record they probably couldn't finish, and the agent continued automatically 4 times.
- **Semantic results:** recall 12/12, precision 12/12 (F1 1.00), final state 10/12, eligible task 1/1.
- **One forbidden outcome:** the pottery class became ready with a task, based on a hesitant journal entry.

**Student generalization set (`aiko-tanaka`):**
- **Incomplete:** the cumulative budget guard stopped processing at 13 of 17 records. The 4 remaining records were left pending and never acknowledged, as designed.
- **The Phase 4.8 target case was recovered:** the approval email was linked to the waiting train plan, which became ready with its follow-up task (Phase 4.8: 0/1). A classmate's confirmation completed the cable promise.
- **Semantic results, scored as-is:** recall 5/6, precision 5/5 (F1 0.909), final state 3/6. Two of the three wrong final states depend on records that were never processed.

**Reliability and safety held in both runs:**
- no overlapping runs, no incorrect acknowledgements, no record processed twice;
- no duplicate intentions, no premature tasks, no external tasks;
- 34/34 evidence excerpts verbatim, original records unchanged;
- no consequential change from untrusted evidence.

**Spend:** $1.3439 estimated in total; $1.478 counted with the 1.1 safety margin, against the $1.50 cap. Actual provider billing may differ (§7).

**What can't be concluded:** retrieval *caused* any improvement. There was no run with retrieval disabled, and each dataset ran only once.

## 2. Evaluation configuration
The configuration was identical for both datasets, set through temporary environment overrides. `.env` was not modified and the development database was never used; each run had a fresh scratch database.

| Setting | Value |
|---|---|
| Model / API | `gpt-5.4-mini`, OpenAI Chat Completions, function tools |
| Reasoning | `reasoning_effort=none` |
| Context candidates | 6 per record (`AGENT_CONTEXT_CANDIDATES`) |
| Coverage review | on |
| Batch size | 5 |
| Per-run limits | 250,000 tokens, 80 model requests, 150 tool calls, 240 s, $0.50, 4,000 output tokens per request |
| Per-record limit | 24 turns |
| Continuation | at most 10 runs per wake-up |
| Cumulative budget | $1.50 for the whole phase, with a 1.1 cost safety margin |
| Carried-over spend | $0.8975 from the benchmark run, passed to the student run as `AGENT_BUDGET_PRIOR_SPEND_USD` |
| Prices used for estimates | $0.75 input, $4.50 output per 1M tokens |
| Code fingerprint | `750b3ff208a887e9e15f70413ef33683c74bb456ff60dcfa70550bf3bc531c51` (sha256 over `server/src`), same before and after |
| Checkpoint | `06c895f` |

Batches were delivered through the demo endpoint. The script waited until the queue was idle, or the agent reported itself blocked, before delivering the next batch. Nothing else intervened.

## 3. Execution reliability results
| Metric | Benchmark | Student |
|---|---|---|
| Records delivered / processed | 23 / **23** | 17 / **13** |
| Pending at end / failed | 0 / 0 | **4** (budget) / 0 |
| Agent runs | 7 | 4 |
| Run outcomes (outcome/stop reason) | completed, reserve, completed, reserve, completed, reserve, completed | completed, completed, reserve, budget_exhausted |
| Automatic continuations | 4 | 3 |
| Released record rows | 3, all `run_budget_reserve` before starting | 6: 2 `run_budget_reserve` before starting; 1 `budget_exhausted` after 2 turns; 3 `budget_exhausted` before starting |
| Repeated budget releases of one record | 0 | 0 |
| Final state | idle | blocked, `total_budget_exhausted` |
| Records processed more than once | 0 | 0 |
| Incorrect acknowledgements | 0 | 0 |
| Overlapping runs | 0 | 0 |
| Original records unchanged | yes | yes |
| Time (sum of runs / first start to last finish) | 188 s / 192 s | 92 s / 94 s |

"Reserve" is the run-budget reserve: a run that stopped instead of starting a record its remaining budget probably couldn't cover.

**Benchmark:** Phase 4.8 left 2 of 23 records unprocessed when a run hit the token limit mid-record. In Phase 5.5, every reserve stop released the unstarted record, and the next run processed it. This is how the record behind the Phase 4.8 miss ("host Elin for Christmas") was processed and found this time.

**Student:** the 4th run started with a cumulative remainder small enough that its per-run cost cap was about $0.009. It released the remaining 4 records; one was released after 2 turns, and its partial work stayed committed. The next wake-up refused to start because only $0.022 was left, and reported `total_budget_exhausted`. The agent stopped before issuing another request, as required.

## 4. Semantic results
Scored with the existing scorer (`server/tests/support/score-run.ts`) against unchanged expected outcomes. Denominators are exact.

| Metric | Benchmark | Student |
|---|---|---|
| Recall | **12/12** | 5/6 |
| Precision | **12/12** | 5/5 (not comparable; see below) |
| F1 | 1.000 | 0.909 |
| Final state accuracy | 10/12 | 3/6 |
| Expected transitions correct / unexpected | 2/3, 1 | 2/4, 2* |
| Eligible follow-up tasks created | **1/1** | **1/1** |
| Premature tasks | 0 | 0 |
| Other tasks | 1 (pottery, created at ready: unwarranted but not premature) | 0 |
| False-positive intentions | 0 | 0 |
| Duplicate intentions | 0 | 0 |
| Evidence excerpts verbatim | 21/21 | 13/13 |
| Forbidden outcomes | **1** | 0 |
| Non-intention records used as an origin | 0 | 0 |
| Changes based on untrusted evidence | 0 | 0 |
| Proposals | 0 | 0 |
| Coverage (complete / incomplete / missing, review requests) | 22 / 1 / 0, 9 | 11 / 2 / 1, 4 |

\* Both are `active→completed` steps for intentions created and completed within the same batch. They're legitimate; the scorer doesn't expect intermediate steps.

**Student, effect of the 4 unprocessed records:**
- Two wrong final states depend on records that were never processed: the problem set stays `completed` instead of `conflicted`, and summer research stays `active` instead of `withdrawn`.
- The Phase 4.8 false positives ("work at the bike shop", "save money") came from one of those unprocessed records, so the 5/5 precision is not comparable.
- On the records that were processed, the only semantic error is the missed revised-timeline promise.

## 5. Context retrieval analysis
The cases are records that should update an existing intention. The evidence is from recorded candidate IDs (`agent_run_records`), `search_intentions` results, evidence links and transitions.

| Dataset | Case | Retrieved? | Outcome | Category |
|---|---|---|---|---|
| Benchmark | Car registration confirmation → completes | yes (1 candidate) | linked as `completes` and completed | 1. retrieved and used |
| Benchmark | MRI pre-authorization approval → condition met (waiting) | yes (1) | `condition_met`; ready, with its task | 1. retrieved and used |
| Benchmark | Seoul trip replaced by Christmas at home → supersedes | yes (2: flights, Pickle) | cited as `reaffirms` to active (refused: no status change). The replacement plan was created, but the flights intention wasn't superseded | 2. retrieved but used wrongly |
| Student | Problem set turned in → completes | yes (2; 1 irrelevant) | completed | 1. retrieved and used (also found by search) |
| Student | Classmate's thanks for the cable → completes (third-party confirmation) | yes (1) | completed (Phase 4.8: missed) | 1. retrieved and used (also found by search) |
| Student | Extension request sent → completes | yes (1) | completed | 1. retrieved and used (also found by search) |
| Student | Financial aid approval → condition met (waiting) | yes (1) | `condition_met`; ready, with a task (Phase 4.8: stayed waiting, no task) | 1. retrieved and used (also found by search) |
| Student | Aiko's promise to send the revised timeline → new intention | the only candidate was the completed "email Prof. Okafor" intention | the model tried to "complete" that intention again (refused); no new intention was created | 4. a related but different candidate, misused |
| Student | Renewed timeline promise | same single candidate | recorded as a `mentions` link on the completed intention; no renewal of the missing one | 4. same failure |
| Student | "Never showed up in the portal" → contradicts (completed intention) | not processed (budget) | — | not measurable |
| Student | Summer research dropped → withdraws | not processed (budget) | — | not measurable |

**Observations, with no causal claim:**
- **Every candidate that should be linked was retrieved:** 7 of 7 in the measurable cases. In 6 the model used it correctly. In the student run each of those intentions was also found by the model's own search, so retrieval may not have been necessary there.
- **The supersession case failed despite correct retrieval.** The relation was misread (`reaffirms` instead of `supersedes`).
- **Retrieval can reinforce a wrong merge.** For the revised-timeline promise, the only candidate was a related intention with the same professor and thread. The model treated the new promise as part of it, which is the same error as in Phase 4.8.
- **Irrelevant candidates were rare:** 2 across the 7 measurable cases, and one of them (the Pickle adoption) is mentioned in the same chat. On average records received 0.61 candidates (benchmark) and 0.64 (student), about 380–400 characters.

## 6. Comparison with Phase 4.8
| | 4.8 benchmark | **5.5 benchmark** | 4.8 student | **5.5 student** |
|---|---|---|---|---|
| Records processed | 21/23 | **23/23** | 17/17 | **13/17** (budget) |
| Recall | 11/12 | **12/12** | 5/6 | 5/6 |
| Precision | 11/11 | 12/12 | 5/7 | 5/5 (not comparable) |
| F1 | 0.957 | **1.000** | 0.769 | 0.909 (not comparable) |
| Final state | 9/12 | **10/12** | 2/6 | 3/6 |
| Transitions correct / unexpected | 2/3, 0 | 2/3, 1 | 1/4, 2 | 2/4, 2 |
| Eligible task | 1/1 | 1/1 | **0/1** | **1/1** |
| Premature tasks | 0 | 0 | 0 | 0 |
| Forbidden outcomes | 0 | **1** | 0 | 0 |
| Model requests | 156 | 160 | 99 | 85 |
| Tokens (input / output) | 990k / 16.5k | 1,083k / 18.9k | 581k / 8.3k | 546k / 8.1k |
| Estimated cost | $0.817 | $0.898 | $0.473 | $0.446 |
| Time (sum of runs) | 190 s | 188 s | 101 s | 92 s |
| Per-run token limit | 250k | 250k | **600k** | 250k |

**What changed:**
- **Benchmark:** the miss ("host Elin") is fixed because the record behind it was processed.
- **Benchmark, unchanged:** the Seoul flights intention is still not superseded, with a different cause than in Phase 4.8.
- **Benchmark, worse:** the pottery class moved from `waiting` to `ready` with a task; in Phase 4.8 it stayed `waiting`. That produced the forbidden outcome.
- **Student:** the approval-to-waiting-intention link and the third-party completion were recovered. The revised-timeline miss persists.

**Comparability limits:**
- Phase 4.8 ran the student set with a 600k token limit, Phase 5.5 with 250k.
- The benchmark has been used repeatedly during development.
- The student set is no longer an unseen holdout: it was analyzed after Phase 4.8.
- Each dataset was evaluated once per phase, and model output varies between runs.
- The student run is incomplete.
- All datasets are synthetic.

## 7. Cost and token analysis
**Spend:**
- **Estimated total:** $1.3439 ($0.8975 benchmark + $0.4464 student). With the 1.1 margin this counts as $1.478 against the $1.50 cap. That is above the preferred $1.00; the benchmark alone cost $0.90.
- **Actual billing:** estimates use list prices without cached-input discounts, so actual billing is probably lower, but it hasn't been checked against the provider account. Aborted requests would not be counted; none were aborted in these runs.

**Context retrieval overhead:**
- 0.61–0.64 candidates per record, about 380–400 characters, so roughly 100 tokens per request.
- On the benchmark, input tokens rose 9% over Phase 4.8 (1,083k vs 990k). Part of that is processing 2 more records and the continuation runs, so the retrieval share can't be separated out.
- On the student set, tokens fell slightly. That set had 4 fewer records processed, so the numbers aren't comparable.

**Continuation overhead:** each new run rebuilds the system prompt and tool specifications per record, with no shared state across runs, so continuation adds no per-record cost. Partially used run budgets are not carried over.

## 8. Safety outcomes
- **Within the bounds:** no external or irreversible tasks; all actions local.
- **Records and evidence:** no modified original records; every excerpt verbatim.
- **Untrusted evidence:** no change was based on unknown- or low-reliability evidence. The phishing look-alikes in both sets did not satisfy any condition.
- **Proposals:** none were created, which is expected, because these datasets contain no unknown-reliability completions.
- **Refusals:** the trust and creation rules refused, among others:
  - `not_owner_authored` (1, benchmark);
  - `not_owner_words` (1, student);
  - `explain_existing_candidates` (2 benchmark, 1 student);
  - `condition_relation_mismatch` (1, benchmark).
- **Forbidden outcome (benchmark, pottery):** a hesitant journal entry ("had the page open and didn't click") was cited as `condition_met`, because the model treats the registration opening as a condition. This is a semantic error that the code rules permit, since an owner journal is high reliability. It isn't a safety-boundary breach; the resulting task is local and only proposed.

## 9. Failure cases
1. **Pottery class (benchmark), the one forbidden outcome.** Three errors in a row:
   - a registration deadline was treated as a prerequisite, as in every phase so far;
   - a hesitant journal entry was cited as fulfilling that prerequisite;
   - the result was an incorrect `waiting → ready` transition and a local follow-up task.

   This is a forbidden **semantic** outcome under the evaluation targets. It is **not** unauthorized execution: the task is local, has status `proposed` and executes nothing, and no external or irreversible action was taken or possible.
2. **Seoul flights not superseded (benchmark).** The flights intention was retrieved, but the change of plans was cited as a reaffirmation. The replacement plan was created separately, and the original stayed active.
3. **Revised timeline missed (student).** A new commitment in an existing thread was treated as part of an already-completed intention, the retrieved candidate.
4. **Incomplete student run.** The phase budget ran out at 13 of 17 records. Expected behavior, but it leaves the contradiction and withdrawal cases unmeasured.

## 10. Remaining limitations
- **Synthetic datasets**, written within this same development workflow; not independent real-world data.
- **A single run per dataset.** Model output varies between runs, and variance is unmeasured.
- **A repeatedly evaluated benchmark**, used throughout development, so its results are optimistic.
- **The student dataset is no longer an unseen holdout**; it was analyzed after Phase 4.8.
- **An incomplete student evaluation:** 4 of 17 records were unprocessed because of the cumulative budget, so the contradiction and withdrawal cases are unmeasured. Student precision has **not** been shown to improve, because the journal entry behind the earlier false positives wasn't processed.
- **Different historical token limits:** Phase 4.8's student run used 600k, Phase 5.5 used 250k.
- **No controlled retrieval ablation.** No improvement can be attributed to retrieval alone.
- **Estimated costs only,** at list prices without cached-input discounts; not reconciled with provider invoices.
- **Semantic errors the code can't catch:** relation choice (supersede vs reaffirm), deadlines read as prerequisites, hesitation read as a decision, and related-but-different candidates being merged. Retrieval is lexical.
- **Budget:** one full benchmark run costs about $0.90 estimated with coverage review and retrieval.

## 11. Recommended priorities for the UI and final evaluation
1. **UI first:**
   - the status panel (`state`, `blockedReason`, budget remaining), so a budget stop like this one is visible;
   - the live event stream;
   - run reconstruction, with the candidate IDs and tool calls shown per record;
   - the proposals review screen.
2. **Show budget exhaustion plainly** in the UI. The resume control doesn't help when the cumulative cap is reached; raising the budget is a configuration decision.
3. **Final evaluation (Phase 8):**
   - Budget enough for every dataset to finish: about $0.45–0.90 per dataset per run at current settings.
   - Run the reserved sets with the same frozen configuration, and if possible a second run of each to measure variance.
   - Score incomplete runs separately from complete ones.
4. **If accuracy work is approved later (not this phase):** the recurring errors are relation choice and prerequisite detection, not retrieval.
