# Phase 7.4 observations (do not implement yet)

Recorded during the isolated Phase 7.3 session. No UI changes in this file’s turn.

## After Step 1 (one user note → MRI plan in Still waiting)

- Home and plan detail are **text-heavy and abstract**. The value (a waiting MRI, blocked on insurance) is clear, but it is restated rather than shown.
- **Plan title, evidence excerpt, and waiting condition repeat the same facts** (pre-authorization, then call Kestrel). The page does not add a new layer (what changed, what is blocked, what to do next) so much as echo the note.
- **Empty sections dominate**: Ready now, Plans that changed, and Needs your review still render full headers, hints, and empty copy. With one waiting plan they crowd out the one thing that matters.
- The experience still reads like a **structured demo of the lifecycle**, not a short “you’re waiting on insurance; nothing else needs you.”

## After Step 2 (approval note → Ready now + follow-up)

- The agent correctly linked the new note to the existing MRI plan, marked the condition met, moved it to ready, and created a next-step task. That is the product working.
- Home still showed the other empty buckets. The one ready plan and its next action should be the whole screen.
- Follow-up status is `proposed` (internal). Ordinary users only need “Call Kestrel…”.

## Constraints for 7.4

Do not weaken trust/safety copy. Do not invent overdue/forgotten from silence. Keep evidence inspectable. Prefer density and hierarchy over new chrome.
