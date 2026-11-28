/**
 * Lifecycle vocabulary shared by the database schema (migration v2) and code.
 * "Not everything unfinished needs to be finished": an intention can end in
 * several legitimate ways besides completion. Keep in sync with
 * db/migrations/0002_lifecycle_integrity.sql (tests verify they match).
 */
export const INTENTION_STATUSES = [
  'active', // intended, no unresolved prerequisites, not yet done
  'waiting', // has at least one prerequisite that is not yet known to be met
  'ready', // all prerequisites met; the action itself is NOT yet done
  'completed', // evidence shows the intended action was done
  'postponed', // deliberately deferred
  'superseded', // replaced by another intention
  'withdrawn', // consciously dropped
  'unknown', // not enough evidence to judge
  'conflicted', // evidence points in different directions
] as const;
export type IntentionStatus = (typeof INTENTION_STATUSES)[number];

/** How a record relates to an intention. */
export const EVIDENCE_RELATIONS = [
  'origin', // where the intention was first expressed
  'reaffirms', // the intention is still held
  'completes',
  'postpones',
  'supersedes',
  'withdraws',
  'contradicts',
  'mentions', // referenced, with no implication for its state
  'condition_met',
  'condition_unmet',
  'condition_failed',
] as const;
export type EvidenceRelation = (typeof EVIDENCE_RELATIONS)[number];

export const CONDITION_RELATIONS = ['condition_met', 'condition_unmet', 'condition_failed'] as const;
export type ConditionRelation = (typeof CONDITION_RELATIONS)[number];

export const CONDITION_STATUSES = ['unknown', 'unmet', 'met', 'failed'] as const;
export type ConditionStatus = (typeof CONDITION_STATUSES)[number];

export const RECORD_SOURCE_TYPES = ['email', 'note', 'calendar', 'chat', 'document', 'other'] as const;
export type RecordSourceType = (typeof RECORD_SOURCE_TYPES)[number];

export const SOURCE_RELIABILITIES = ['high', 'medium', 'low', 'unknown'] as const;
export type SourceReliability = (typeof SOURCE_RELIABILITIES)[number];

export const TRANSITION_ACTORS = ['agent', 'user', 'system'] as const;
export type TransitionActor = (typeof TRANSITION_ACTORS)[number];

export const TASK_STATUSES = ['proposed', 'pending', 'in_progress', 'done', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** `local` = changes only Loose Ends' own database. */
export const ACTION_KINDS = ['local', 'external', 'irreversible'] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

export const AGENT_RUN_TRIGGERS = ['manual', 'file_watch', 'schedule', 'api'] as const;
export const AGENT_RUN_STATUSES = ['running', 'succeeded', 'failed', 'aborted'] as const;
export const TOOL_EVENT_STATUSES = ['requested', 'denied', 'succeeded', 'failed'] as const;
