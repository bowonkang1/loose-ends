# Phase 7.3 — Preflight and budget approval

Stopped here. **No paid model requests have been made.** Not committed. Phase 8 not started. `.env` and `server/data/loose-ends.db` were not modified.

## Current state

Uncommitted Phase 7 UI is wired to the live API (`/api` proxy → `127.0.0.1:3001`). Health is `ok`, schema v6.

The process that is running now is **not** a product session:

| | Running now | Isolated session (prepared) |
| --- | --- | --- |
| Database | `server/data/loose-ends.db` (24 records, 24 unread) | `server/data/phase-7-3-session.db` (empty, schema v6) |
| Agent | `AGENT_ENABLED=false` → UI shows off | Off until you approve; then OpenAI, not mock |
| Control | paused in the development DB | fresh DB defaults to `active` |
| Demo | 3 of 6 batches already in | 0 of 6 |

Frontend ↔ backend: composer → `POST /api/records`; Example → `POST /api/demo/next-batch`; Home/My plans/follow-ups/review read live lists. Home already buckets Ready now / Still waiting / Plans that changed / Needs your review from those APIs.

## Isolated environment

Created `server/data/phase-7-3-session.db` (gitignored, like other runtime DBs). Development DB record count is still 24; mtime unchanged.

Launcher: `scripts/phase-7-3-session.sh`

- Overrides `DATABASE_PATH`, `TRACE_DIR`, `INBOX_WATCH=false`, cumulative budget.
- Does **not** write `.env`.
- Leaves `OPENAI_API_KEY` in `.env` (present locally; never printed here).
- Enables the agent only if `PHASE_73_ENABLE_AGENT=1`.

## Agent configuration (proposed session)

From local `.env` plus session overrides. Values only, no secrets.

| Setting | Value |
| --- | --- |
| Provider | `openai` (not mock) |
| Model | `gpt-5.4-mini` |
| Reasoning | `none` (required for this model + tools) |
| Coverage review | on (default) |
| Per-run cap | `$0.50` estimated |
| Safety margin | `1.1` |
| Batch size | 5 records per run |
| Max runs per wake | 10 |
| Owner | Noa Lindqvist (from the demo manifest unless you set owner env vars) |

A local `OPENAI_API_KEY` is set. The agent is still **disabled** until you approve.

## Proposed cost limit — waiting for approval

Phase 5.5 processed ~23 Noa records (initial–b02) at about **$0.90** estimated. The full demo is 6 batches / ~41 records, plus one note you type.

| Scope | Estimated spend | Suggested cap |
| --- | --- | --- |
| Composer note + initial + b01 + b02 (waiting → ready + follow-up) | **$1.00–$1.40** | — |
| Those plus b03–b05 (withdrawn pottery, MRI booked, MRI done) | **$1.50–$2.10** | — |
| Conservative session cap (includes 1.1 margin and a retry) | — | **`$2.50` (`AGENT_TOTAL_BUDGET_USD`)** |

Per-run `$0.50` still applies. When the cumulative estimate × 1.1 hits `$2.50`, no further paid request starts.

**Approve this cap (or name a different number) before I enable the agent.** I will not start paid execution, will not use mock as a stand-in, and will not change `.env`.

## How you will open it (after approval)

1. Stop the current `npm run dev` (it is bound to the development database).
2. From the repo root:

```bash
PHASE_73_ENABLE_AGENT=1 ./scripts/phase-7-3-session.sh
```

3. Confirm the server log contains `enabled: provider=openai model=gpt-5.4-mini` and does **not** say `MOCK`.
4. Open [http://127.0.0.1:5173](http://127.0.0.1:5173). You should see the empty first-time home (isolated DB has no records).

Until you approve, you can dry-run the empty UI against the isolated DB without paying:

```bash
./scripts/phase-7-3-session.sh
```

(Agent stays off.)

## What to click and watch (ordinary-user path)

Do this only after the OpenAI agent is on. Outcomes are **not guaranteed**; the model can miss or over-create. Do not treat this list as a script the UI must match.

**Thread A — a note you write**

1. On Home, paste something explicit and conditional, e.g. you will schedule an MRI only after insurance approves it. Save.
2. Open **Activity**. A run should start (`providerMode` must be `openai`).
3. Return to **Home**. If the agent treated it as a plan, it should land under **Still waiting**, with the condition in the evidence.

That note is **unverified**. The agent may remember it and may ask you to review a completion later. It must not mark the plan done from that note alone.

**Thread B — simulated Noa records (trusted, labeled simulated)**

4. **Example → Deliver initial**. This is a whole week of notes, not one record. Watch Home / My plans fill. Look for the pottery signup (“when registration opens”) and the knee MRI (depends on prior authorization).
5. Deliver **b01**. Pottery registration opened; Noa did not click. See whether the pottery plan stays waiting or is only mentioned — hesitation is not completion.
6. Deliver **b02**. Insurance approval for the MRI. Watch for **Ready now** and a **follow-up** such as calling Kestrel. Open the plan: original excerpt vs new evidence should both be there.
7. Optional **b03**: pottery let go → **Plans that changed**. Optional **b04** / **b05**: appointment, then the scan itself → possible **Done** if the agent treats that as completion.

**Also look for (not hardcoded)**

- Someday/maybe list (Italian, herb garden): should often **not** become a plan.
- Landlord “I’ll check on pets”: waiting, not ready.
- Draft email: must not count as something that happened.

If Home is empty after a run, check Activity: mock, budget stop, or pause — not a silent success.

## Functional blockers (now)

1. **Agent off** on the running server. That is why Home has records and no plans.
2. **Wrong database** for a clean walkthrough: 24 leftover unread records, demo already at b03, control **paused**. Isolated DB fixes this; you must restart `npm run dev` to use it.
3. **Demo delivers batches**, not single later records. “One new email” is still a weekly bundle.
4. **Composer notes cannot close a plan.** Completions in the MRI story should come from simulated (trusted) records, or from a review item you approve.
5. **Many plans at once** after `initial`. The product will feel like a demo dump until later batches attach to those threads. Record this as a UX issue; do not redesign in 7.3.
6. **`$1.00` is already in `.env` as `AGENT_TOTAL_BUDGET_USD`.** The isolated script overrides it to `$2.50` for this session only. The development `.env` is left at `$1.00`.
7. No product-level “agent is thinking” besides Activity live events and the Listening/Running dot.

No frontend/backend integration bug found that would block a real run once the isolated process is started with the agent on.

## UX questions (observe after the live run; no redesign yet)

| Question | What to look at |
| --- | --- |
| What is this for? | Empty-home lede and three benefits |
| What first? | Composer vs Example |
| What did it discover? | Home buckets vs a long My plans list after `initial` |
| Why did it change? | Plan detail evidence thread |
| What next? | “Next:” on Home / Follow-ups |
| What is it waiting for? | “Waiting on:” condition line |
| When uncertain? | Needs your review; mixed signals; no action |

Current screenshots (agent off, development DB): `verification/phase-7-2/`. Live isolated screenshots after approval.

## Constraints honored

- Development database preserved.
- `.env` not edited; no keys copied into repo files or this report.
- Reserved evaluation datasets not read (`evaluation/*/expected-outcomes.json` untouched). Walkthrough uses `fixtures/synthetic/noa-lindqvist/` only.
- Mock not substituted.
- No commit, push, Phase 8, or architecture change.

**Checkpoint:** reply with approval of **`$2.50` cumulative** (or another cap) and I will start the isolated OpenAI session only.
