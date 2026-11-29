import { randomUUID } from 'node:crypto';

/** Readable prefixes make IDs self-describing in logs and traces. */
export const ID_PREFIXES = {
  record: 'rec',
  intention: 'int',
  condition: 'cnd',
  evidence: 'evl',
  transition: 'trn',
  task: 'tsk',
  agentRun: 'run',
  toolEvent: 'tev',
  proposal: 'prp',
} as const;
export type IdKind = keyof typeof ID_PREFIXES;

export function newId(kind: IdKind): string {
  return `${ID_PREFIXES[kind]}_${randomUUID()}`;
}
