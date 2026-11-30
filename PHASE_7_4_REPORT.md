# Phase 7.4 — Completion path and product focus

Stopped for submission prep. Not committed.

## 1. Completion classified as Mentions

**What happened.** Run `run_ff57109e…` (openai, ~$0.027) processed the completion note. Summary: linked as a mention; plan stayed `ready` because reliability was unknown. Queue processed, **zero** `change_proposals` rows. Evidence `evl_78bf6f14…` is `mentions`. Backend did not reject a proposal; none was attempted.

**Cause.** Model reasoning, steered by the prompt. Not a UI bug. Trust policy correctly forbids *applying* completed from unknown-reliability records. The intended path is `propose_change` (user decides). The system prompt instead said unknown records “can only inform (mentions…)” and the procedure list omitted `propose_change`. The model followed that and stopped at mentions. Existing evidence/audit rows were left unchanged.

**Fix (narrow).** Prompt + `propose_change` tool text now say: unknown-reliability owner words that state done/dropped/replaced → `propose_change`, not mentions-only. High/medium still `update_intention`. Low still cannot close. Approval policy unchanged. No MRI-specific rules.

**Is it fixed?** The *policy/prompt* is fixed for **future** records. The stored MRI completion is **not** fixed: it remains `mentions` / “Related”, the plan remains `ready`, and there is still no proposal. Reprocessing would require a new paid run. We did not rewrite history.

## 2. Product refocus

Home’s primary object is the **latest persisted discovery**: what changed, the evidence excerpt, then Do next or Waiting for. Origin transitions (Started → …) are omitted so Home is not a lifecycle dump. Plans already covered by that discovery are not listed again. Pending proposals stay at the top with Confirm / Keep as is. Composer stays at the bottom; Kind / earlier / author / ref stay behind **More details**. After you save a note, a result line is the stored run summary or pending proposal — not invented copy. Empty Home still leads with **Remember less. Follow through.**

Nav: Home, My plans, Records. Example and Activity stay secondary. Plan list filters: All / Open / Done / Changed. Plan detail leads with next action / waiting, then **Why**, then history under details.

## Verification

- Client + server typecheck; 19 client tests; `agent-ready` (12) passed.
- Browser Home: hero is waiting→ready + Cobalt excerpt + Do next “Call Kestrel…”. Origin transition not listed. No second plan row. Composer at bottom.
- My plans: one plan, Ready now. Detail: next action + Why (completion still Related).
- Isolated DB: 3 openai runs, ~$0.10 spent, cap $2.50. Development DB still 24 records. `.env` untouched.

## Demo (judges, no extra paid run)

Isolated app: `PHASE_73_ENABLE_AGENT=1 ./scripts/phase-7-3-session.sh` → http://127.0.0.1:5173

1. Home: insurance approval moved the MRI from waiting to ready; next action is the call.
2. My plans → the MRI plan: next action, Why (started / condition met / related completion).
3. Records: three API notes in order. Do not deliver synthetic batches here (they would write this DB).
4. Closing a plan from an unverified note still needs Confirm. The existing “That’s done” note was mentions-only; a **new** note after the prompt fix is what would open a proposal.

Do not reset `server/data/phase-7-3-session.db`. Do not process the whole Noa dataset on this session.

## Unresolved

- The MRI plan is still **Ready now**; completion is still a mention. Demo of approve-to-done needs a **new** note after the prompt fix (or a trusted synthetic record).
- Plan titles are only truncated in lists; stored titles stay long.
- Composer trust copy is still a full paragraph (policy, not decoration).
- `node --watch` restarted the agent while server files were saved; no extra records were queued.

Ready for final submission prep.
