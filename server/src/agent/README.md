# agent/

**Implemented:** lifecycle vocabulary (`intention-states.ts`) and pure lifecycle
rules (`lifecycle.ts`): which evidence relation may justify which status,
condition consistency, and the chronology/reliability check for overwriting an
established state.

**Planned:** the reasoning loop (extract intentions, link evidence, propose
transitions). It must make all state changes through `services/intentions.ts`.
