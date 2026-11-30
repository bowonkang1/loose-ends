# Phase 6 Report: Focused Graphify Integration (developer tooling)

## Summary
- **Graphify is used as offline developer tooling.** I built a code knowledge graph of Loose Ends' TypeScript server, client and SQL migrations, and used it to answer two architecture questions for the Phase 7 UI.
- **No application code, runtime dependency, database or agent behavior changed.**
- **Treg is deferred**, as decided.
- **Sponsor challenge:** this is developer-only usage. It does **not** by itself establish eligibility for the main Graphify challenge ("Graphify at the core of your build: the hosted app, an MCP connection from your agent, or a project built on the open source repo"). Loose Ends' runtime does not use Graphify.

## Installation and verification
| Check | Result |
|---|---|
| Package identity | PyPI `graphifyy` 0.9.123. Its metadata names `https://github.com/Graphify-Labs/graphify` as the repository, which the README calls official; homepage graphify.com; license Apache-2.0. No similarly named package was used |
| Python | 3.14.7 (requires ≥ 3.11.5, < 3.15) |
| Isolation | A virtual environment outside the repository, in a temporary scratch directory. No global install, no `graphify install` (it would add assistant hooks), no git hooks |
| TypeScript support | Verified: the package depends on `tree-sitter-typescript`, and the graph contains 523 nodes from `.ts` files and 4 from `.tsx` files with call, import and reference edges (below) |
| SQL support | The official `graphifyy[sql]` extra was needed for the migrations; without it the 6 `.sql` files contributed nothing |
| Offline / privacy | `extract --code-only` (local tree-sitter AST) and `cluster-only --no-label` (no LLM community naming). The report states "Token cost: 0 input · 0 output". Both ran with a cleared environment (no API keys) and a throwaway HOME, with query logging disabled |

**Commands, with a placeholder for the scratch path:**
```
python3 -m venv <scratch>/graphify-venv
<scratch>/graphify-venv/bin/pip install graphifyy          # then: pip install "graphifyy[sql]==0.9.123"
# allowlisted copy: server/src, client/src, package.json files, tsconfig files, client/vite.config.ts
env -i PATH=/usr/bin:/bin HOME=<scratch>/graphify-home GRAPHIFY_QUERY_LOG_DISABLE=1 graphify extract . --code-only
env -i … graphify cluster-only . --no-label
graphify god-nodes | explain "agentRouter()" | path "proposalsRouter()" "applyIntentionChange()" | affected "readControl()" | cycles
```
`scripts/graphify-architecture.sh` reproduces this from the same allowlist; it produced the identical graph.

## Graph generation results
- **Corpus:** 76 allowlisted files (71 code), indexed in about 3 s.
- **Graph:** 727 nodes, 1,607 edges, 30 communities.
- **Edges:** 99% extracted directly from the syntax tree (13 inferred, confidence 0.85):
  - `contains` 549;
  - `imports` and `imports_from` 561;
  - `calls` 269;
  - `references` 78;
  - `method` 76;
  - `triggers` 27 and `indexes` 17, from the SQL migrations.
- **Communities:** unnamed, because labeling would need an LLM.

## Architecture findings (what Graphify actually showed)
**Q1. How do the frontend-facing API routes connect to the agent runtime, services and database?**
- **The runtime is reached only through an interface.** `agentRouter()` (`routes/agent.ts`) has no static edge to `createAgentRuntime()`. The runtime is wired in `index.ts`, which imports `runtime.ts` (shown as a 2-hop path), and is injected through `AppContext.agent()`. The router's direct calls are only `readControl`, `writeControl`, `auditEvents`, `queueCounts`, `parseInput` and `PublicError`.
  - **For Phase 7:** the UI talks to the runtime only through the routes, and the routes keep working without a configured agent (database-backed control, audit and queue reads).
- **The user's approval path is short and static:** `proposalsRouter()` calls `decideProposal()`, which calls `applyIntentionChange()` (2 hops, all extracted).
- **`applyIntentionChange()` is the shared mutation hub.** Its reverse dependencies are the agent tools, the gateway and runtime imports, and `decideProposal()`/`proposalsRouter()`. The user and agent paths converge in the same service.
- **No circular import dependencies** were found.

**Q2. How do agent control, SSE monitoring, evidence and proposal approval connect?**
- **`readControl()` is the single source of control truth.** Its callers are the runtime's `mode()`, `setControl()`, `processRecord()` and `runOnceInner()`, plus `agentRouter()` and `writeControl()`. This confirms the documented design: run, record, tool and route checks all read the same row.
- **Audit and SSE:** `auditEvents()` is called by `agentRouter()` (history, the stream's replay) and by the event bus's `since()`. Writes to the audit table happen inside `createAgentEvents()`.
- **The database protections are in the graph:** `agent_audit_events`, `agent_audit_events_no_update` / `_no_delete`, `change_proposals_decide_once` / `_no_delete`.
- **`createProposal()`** connects to `excerptOccursIn()` and `latestTransitionId()`, the verbatim and staleness basis that approval later re-checks.

**Limitations Graphify exposed** (these matter when using the graph for Phase 7):
- **The runtime's events are under-counted.** Only 4 edges reach `emit()`, from the gateway's `audit()` and `emitMutations()` and the events module. The runtime emits most events inside closures within `createAgentRuntime()`, and those aren't attributed. **Use the `AgentEvent` type union in `agent/events.ts` (and `PHASE_5_REPORT.md` §8) as the SSE schema, not the graph.**
- **The agent tools' calls are missing.** Tool implementations are object-literal methods in the `AGENT_TOOLS` array, so their calls (such as `propose_change` → `createProposal`) appear only as a file-level import.
- **Calls through interfaces are invisible**, for example `ctx.agent()?.pause()`.

## Files created or modified
- **New:**
  - `scripts/graphify-architecture.sh`: opt-in developer script; nothing runs it automatically;
  - `PHASE_6_REPORT.md`.
- **Modified:**
  - `.gitignore`: ignores `graphify-out/`;
  - `HANDOFF.md`, `README.md`, `AGENT.md`: status and roadmap lines.
- **Not committed:** the generated `graph.json` (632 KB), `graph.html` (680 KB) and `GRAPH_REPORT.md`. They're large, regenerable, and the report is mostly unnamed communities.

## Privacy checks
- **Indexed:** only the allowlisted copy, checked before indexing: no `.env`, databases, JSONL traces, `node_modules`, fixtures or evaluation data. The reserved datasets were never read.
- **Nothing left the machine:** code-only extraction, no API keys in the environment, no LLM labeling, 0 tokens.
- **Outputs are path-clean:** the generated report and graph contain no absolute user paths or usernames (checked).
- **Nothing was uploaded** to graphify.com or any hosted MCP.

## Sponsor challenge limitations
- **What would actually qualify** for the Graphify challenge is runtime use: the hosted app, an MCP connection *from the agent*, or a product built on the open-source repository. Adding Graphify MCP to Loose Ends' agent would give the agent a new external, network-reaching tool, which conflicts with the project's safety boundary (no arbitrary network or filesystem tools). It also has no clear user value, because Loose Ends reasons over personal records, not code. Not recommended.
- **The separate "post" challenge** (building with Graphify) can honestly cite this developer use.
- **Treg is deferred.** Its challenge ("reach the APIs your agent needs through one key") is not addressed.

## Readiness for Phase 7
**Ready.** For the UI, the relevant contracts are:
- the routes in `routes/agent.ts` (status, control, stream, runs, events) and `routes/proposals.ts`;
- the event schema in `agent/events.ts`;
- the frontend requirements in `PHASE_5_REPORT.md` §15.

The graph confirmed that the UI needs nothing beyond these routes.
