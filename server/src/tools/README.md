# tools/

`types.ts` defines the `ToolDefinition` contract. A tool's `sideEffect`
determines its policy decision (`safety/policy.ts`); there is no per-tool
override. External and irreversible tools are currently denied.

**Planned:** purpose-specific tools with Zod input schemas, never generic SQL,
shell, filesystem, or network tools. No tools exist yet.
