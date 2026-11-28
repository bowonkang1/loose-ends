# services/

**Implemented:**
- `records.ts`: `ingestRecord`. Original records are immutable; identity is
  (source type, locator, time, content hash).
- `intentions.ts`: `createIntention` and `applyIntentionChange`, the only
  sanctioned way to change intention state. Each call runs in one transaction.

**Planned:** LLM client wrapper (OpenAI SDK), SSE broadcaster.
