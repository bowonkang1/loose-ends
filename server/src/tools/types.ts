import type { z } from 'zod';

/**
 * Contract for tools the agent may call. Every call must pass
 * `safety/policy.ts#evaluateToolCall` first. Tools must be purpose-specific with
 * a Zod input schema: no generic SQL, shell, filesystem, or network tools.
 * No tools are registered yet.
 */
export type ToolSideEffect = 'none' | 'read_local' | 'write_local' | 'external' | 'irreversible';

export interface ToolDefinition<I extends z.ZodType = z.ZodType, O = unknown> {
  name: string;
  description: string;
  input: I;
  /** Determines the policy decision; there is deliberately no per-tool override. */
  sideEffect: ToolSideEffect;
  run(input: z.infer<I>): Promise<O>;
}
