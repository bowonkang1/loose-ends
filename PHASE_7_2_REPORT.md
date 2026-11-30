# Phase 7.2 — Product clarity and first-time experience

Stopped here for review. Not committed. Phase 8 not started.

## Previous usability problems

The UI still worked, but it explained the **system** instead of the **product**.

- The empty home described architecture (queue, adapters, control mode) rather than why someone would use Loose Ends.
- The first action was not obvious. Seven primary nav items competed: Home, Intentions, Records, Follow-ups, Decisions, Agent, Inbox.
- Ingestion asked for source refs and offset timestamps before the note itself.
- Home after records existed still felt like a dashboard of internals, not Ready now / Still waiting / Changed / Needs review.
- Demo delivery lived in a technical Inbox next to a raw `POST /api/records` form, which implied mail/calendar connectivity that does not exist.
- Copy used “intentions,” “ingest,” and “unknown-reliability” without saying that silence is not lateness.

## What changed

Visual tokens, type, and brand mark are unchanged. Backend APIs, provenance, and safety controls are unchanged. No paid model calls, no reserved eval datasets, no development-database writes during verification.

**First-time home** (zero records): two entry points — add a note (composer on the page) and walk through the labeled example. The three benefits are stated in plain language. After save, copy explains that the note is stored, queued, and either becomes a plan or a review item.

**Record composer** (`#/add`): content first; kinds Note / Email / Chat / Calendar / Document; auto `api:{kind}-{timestamp}` refs (reserved connector prefixes avoided); timestamp defaults to now, optional “this happened earlier”; author/ref under More details; unverified-source copy without weakening the trust policy.

**Populated home**: live `GET` data for Ready now, Still waiting, Plans that changed, Needs your review, plus evidence excerpts and next follow-up when present. Empty buckets say so honestly. Copy states that silence is not a missed deadline.

**IA**: primary Home, My plans, Records, Add a record. Secondary Example, Activity. Follow-ups and review remain at `#/follow-ups` and `#/review`, linked from Home (“See all”) and Activity. File-drop watcher moved to Activity. Hash aliases keep old `#/inbox`, `#/intentions`, `#/proposals`, `#/tasks` working.

**Guided example** (`#/example`): Noa Lindqvist story (pottery commitment → later journal evidence). Deliver next batch uses `POST /api/demo/next-batch`. Live lists come from APIs. Banners distinguish agent off / mock / real model. No hardcoded AI outcomes.

## Verification

`npm run verify` passed: typecheck, 369 server tests, 14 client tests, client build.

Browser (dev at `http://127.0.0.1:5173`), desktop 1280×800 and mobile 390×844:

| Surface | Result |
| --- | --- |
| First-time empty home | Implemented; this workspace already has 24 records, so the live session shows populated home. Empty layout matches the same composer as `#/add`. |
| Populated home | Four outcome sections; truthful “agent is off” when unconfigured. |
| Composer | Content-first; advanced details and earlier-time work; no Gmail/calendar claim. |
| Example | Story + live demo progress (3 of 6); did **not** deliver the next batch (would write the DB). |
| Records / evidence | Live list and pottery journal `journal:2026-10-04`. |
| Review / follow-ups | Empty because the agent is `not_configured` — not fabricated. |
| Activity | Pause/resume/cancel/emergency stop present; file drop labeled as local, not mail. |

Screenshots: `verification/phase-7-2/`.

Did not: ingest a new note, deliver a demo batch, resume the agent, or call a paid model.

## Remaining limitations

- This development session has records queued and **no interpreted plans**, because the agent is off. Home buckets and My plans are empty for that reason. A populated “Ready now” list needs a configured (mock or real) run — not UI fiction.
- First-time empty home was not re-shot against a blank database (constraint: do not modify the development DB).
- Filter chips on My plans still list every lifecycle state; that is accurate but dense.
- Record detail still shows adapter JSON for provenance. That is secondary and correct for trust, but not consumer-simple.
- Mobile nav drawer screenshot did not capture the overlay reliably; the composer and home layouts were checked at 390px.

Ready for review before commit or Phase 8.
