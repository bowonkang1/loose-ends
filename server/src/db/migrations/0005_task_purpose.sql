-- v5: what a follow-up task is for.
--   next_step            the intended action itself (only once nothing is waiting on a prerequisite)
--   advance_prerequisite an action that moves an unresolved prerequisite forward (the only kind
--                        allowed while an intention is waiting); tied to that condition
-- FROZEN once committed: never edit; add a new migration instead.

ALTER TABLE tasks ADD COLUMN purpose TEXT NOT NULL DEFAULT 'next_step'
  CHECK (purpose IN ('next_step', 'advance_prerequisite'));
ALTER TABLE tasks ADD COLUMN condition_id TEXT REFERENCES intention_conditions(id);

CREATE TRIGGER tasks_prerequisite_needs_condition BEFORE INSERT ON tasks
WHEN (NEW.purpose = 'advance_prerequisite') <> (NEW.condition_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'advance_prerequisite tasks need a condition; other tasks must not have one'); END;
