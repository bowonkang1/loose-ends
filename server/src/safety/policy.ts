import type { ActionKind } from '../agent/intention-states.ts';
import type { ToolDefinition, ToolSideEffect } from '../tools/types.ts';

export type Decision = { allowed: true } | { allowed: false; reason: string };

export function actionKindOf(sideEffect: ToolSideEffect): ActionKind {
  return sideEffect === 'external' || sideEffect === 'irreversible' ? sideEffect : 'local';
}

/**
 * Phase policy: actions confined to Loose Ends' own database are allowed;
 * external and irreversible actions are blocked outright until an approval
 * system exists. Enforced again by database triggers on `tasks`.
 */
export function evaluateAction(kind: ActionKind): Decision {
  return kind === 'local'
    ? { allowed: true }
    : { allowed: false, reason: `${kind} actions are blocked in this phase` };
}

export function evaluateToolCall(tool: Pick<ToolDefinition, 'name' | 'sideEffect'>): Decision {
  return evaluateAction(actionKindOf(tool.sideEffect));
}
