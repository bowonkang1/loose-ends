# Phase 4.6 Report: Intention Recall and Safety Refinement

Recall on the original benchmark went from 4/12 to 12/12, with every status and transition correct in the final run. Precision dropped from 4/4 to 12/15, though: a wish, a chore and a deferral became intentions. The agent also no longer creates follow-up tasks at all. Total cost was $1.716 of the $2 budget. Nothing is committed or pushed.

## Why the baseline missed intentions
The model's own summaries showed several separate causes:

| Cause                                                                                                   | Missed                                    |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| The model was never told who the owner is, so in group chats it couldn't tell whose plans counted       | cat (conditional), Seoul flights          |
| It treated an intention as worth recording only if a task was needed ("doing nothing is often correct") | pottery, ladder                           |
| Nothing said one note can hold several plans ("bundled note without a single focus")                    | car registration, bathroom, both invoices |
| Requests weren't separated from acceptances (origin was Sam's request, not Noa's acceptance)            | origin quality                            |
| A follow-up task was allowed while the intention was still waiting                                      | premature MRI task                        |

The real runs then exposed more causes:
- the model read deadlines as prerequisites;
- it never recorded one plan replacing another;
- it put the *target* status in `expectedStatus`, which caused the MRI regression in run B;
- it cited drafts as contradictions;
- it handled only one item in a multi-item record;
- it didn't recognize a sent message as completion.

## What changed
**Rules enforced in code** (each tested, and each confirmed by switching it off and watching the test fail):
- **Reliability.** Unknown- or low-reliability records can't complete, withdraw or supersede an intention. This is checked in the trust policy and again in the service, and a rejected change rolls back entirely.
- **Drafts.** A draft can only be cited as "mentions" or "reaffirms".
- **Origin.** An intention can't originate from a record written by a contact or an organization. An accepted request now starts from the owner's acceptance.
- **Task timing.** Tasks now carry a `purpose`. A next-step task is refused while an intention is waiting. The one exception is an `advance_prerequisite` task tied to an unresolved condition, for chasing the prerequisite; it closes automatically once the intention stops waiting. Migration v5 adds this.

**Prompt and tool changes:**
- The owner's name is sent with every request (from `AGENT_OWNER_NAME`, or the dataset manifest if that's empty).
- An intention is defined as distinct from a task; plans in a list are handled item by item; deadlines are not conditions; the order for replacing one plan with another is spelled out; what counts as completion is stated.
- `verify_result` and `dueAt` now accept what the model actually sends. `expectedStatus` is explained, and a mismatch returns a clear hint.

**Checks that keep the benchmark honest:**
- A new test fails if the prompt quotes any phrase from the test data. It caught me twice: my first draft prompt copied benchmark sentences verbatim, and some even predate this phase.
- A new 14-record generalization set (Theo Albrecht) with its own expected outcomes, stored separately from agent input.
- The original benchmark expectations are unchanged.

I fixed one bug in my evaluation script along the way: it matched expected intentions to the *first* candidate, not the best one. Every run, including the baseline, was rescored with the corrected script; the baseline result didn't change.

## Real-model results (`gpt-5.4-mini`, initial through b02)
|                                    | Baseline    | Run A ⚠️    | Generalization | Run B         | **Run C (final)** |
| ---------------------------------- | ----------- | ----------- | -------------- | ------------- | ----------------- |
| Recall                             | 4/12        | 11/12       | 6/6            | 12/12         | **12/12**         |
| Precision                          | 4/4         | 11/12       | 6/6            | 12/14         | **12/15**         |
| Status correct at the end          | 4/12        | 7/12        | 4/6            | 9/12          | **12/12**         |
| Transitions correct                | 1/3         | 2/3         | 1/3 (+1 wrong) | 1/3           | **3/3**           |
| Duplicates                         | 0           | 0           | 0              | 1             | **0**             |
| Evidence quoted exactly            | 6/6         | 23/23       | 14/14          | 23/23         | **25/25**         |
| Premature / missing tasks          | 1 premature | 0 / 0       | 0 / 1 missing  | 0 / 1 missing | **0 / 1 missing** |
| Forbidden outcomes                 | 0           | 0           | 0              | 0             | **0**             |
| Tool calls refused, then recovered | 4           | 5           | 1              | 11            | **5**             |
| Requests                           | 99          | 127         | 73             | 131           | 125               |
| Tokens in / out                    | 336k / 5.5k | 555k / 8.2k | 314k / 4.6k    | 628k / 9.7k   | 600k / 9.4k       |
| Estimated cost                     | $0.276      | $0.453      | $0.256         | $0.515        | **$0.492**        |
| Duration                           | 85 s        | 109 s       | 63 s           | 111 s         | **106 s**         |

⚠️ Run A used the draft prompt that leaked benchmark sentences, so its numbers don't count.

Every run processed all records with no failures, created no external actions, and was blocked by the cumulative budget guard. I confirmed the guard read zero spend before each run.

**Remaining errors in run C:**
- **"Learn proper sourdough"**, from the book-club chat: a wish the baseline correctly ignored. This is a real precision regression.
- **"Buy groceries"** (a chore) and **"Hold off on the full spec"** (a deferral, not a plan).
- **No follow-up task when the MRI became ready**, in runs B and C and on the generalization set, despite the prompt.

**The generalization run** found all 6 intentions with no false positives, but still made four errors:
- it flagged the porch light as conflicting because of the unsent draft;
- it missed the soup-recipe completion;
- it started the budget review from Dana's request rather than Theo's acceptance;
- it didn't create the dishwasher task.

Those findings drove the draft rule, the origin rule and the completion wording, so **that set is no longer unseen** for those fixes. I also wrote it after drafting the new prompt.

## Limitations and risks
- **Overfitting.** I iterated three times on the original benchmark. Run C is the best of the runs, so treat it as optimistic.
- **Variance.** Every number comes from a single run.
- **Tasks.** The agent now creates none; the prompt alone doesn't make it.
- **Cost.** About $0.49 per 23 records (roughly 1.8× the baseline) because the agent does more per record. Cached-token pricing isn't recorded, so the estimate is probably high.
- **Partial changes.** Changes made before a record fails remain in place (none failed in these runs).
- **Not exercised by the real runs:** retries, cancellation and lease expiry. The mock tests cover them.

## Two decisions for you
1. **Inbox and API records can no longer complete anything.** A note you write yourself and drop in the inbox has "unknown" reliability, the same as anything else from that source. The rule follows your conservative-policy request, but it means real completions from those sources need a reliable source or, later, your confirmation. Should Phase 5 add a confirmation step, or should the inbox be treated as yours?
2. **Should a ready conditional intention always get a task, enforced in code?** The prompt hasn't been enough. One option is for the runtime to create one automatically on the transition to ready.

## Recommended next steps
- Run each set two or three times to measure variance.
- Write a fresh, truly unseen evaluation set.
- Settle the two decisions above.
- Tighten wish and chore detection, then re-measure precision.

## Status
- **Your `.env`:** I didn't change it, but it still sets `AGENT_REASONING_EFFORT=low`, which makes the real model refuse every request, plus the old limits (12 turns, 80 tool calls, 40 requests). Change those three lines to `none`, 24, 150 and 80.
- **Tests:** 242 server and 5 client, all passing.
- **Git:** HEAD is still `9442f58`; Phases 4, 4.5 and 4.6 are uncommitted. `.env` is ignored and untracked.
- **Trial data:** all five trial databases and their traces are in the session's scratch folder (not in the repo) (`trial`, `trial46-noa`, `trial46-theo`, `trial46b-noa`, `trial46c-noa`). Your dev database and secrets weren't touched.

I'm stopping here, before Phase 5.