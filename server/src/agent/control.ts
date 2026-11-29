import type { Db } from '../db/connection.ts';
import type { ControlMode } from './events.ts';

/*
 * Persistent execution control (Phase 5.2). The single agent_control row is
 * the source of truth for whether the agent may run, and survives restarts:
 *
 *   active   runs start automatically when records are queued
 *   paused   no new runs; an active run finishes its current record, then stops
 *   stopped  emergency stop: the active run is aborted, no tool call or write is
 *            authorized, nothing restarts until the user explicitly resumes
 *
 * Cancellation of a run moves the agent to `paused` (reason "cancelled"), so it
 * does not restart on its own.
 */

export interface ControlState {
  mode: ControlMode;
  reason: string | null;
  actor: 'user' | 'system';
  updatedAt: string;
}

export function readControl(db: Db): ControlState {
  const row = db.prepare('SELECT mode, reason, actor, updated_at AS updatedAt FROM agent_control WHERE id = 1').get() as ControlState | undefined;
  return row ?? { mode: 'active', reason: null, actor: 'system', updatedAt: new Date(0).toISOString() };
}

/** Set the mode; returns the previous state. */
export function writeControl(db: Db, mode: ControlMode, reason: string | null, actor: 'user' | 'system'): ControlState {
  return db
    .transaction(() => {
      const previous = readControl(db);
      db.prepare(
        `INSERT INTO agent_control (id, mode, reason, actor, updated_at) VALUES (1, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(id) DO UPDATE SET mode = excluded.mode, reason = excluded.reason, actor = excluded.actor, updated_at = excluded.updated_at`,
      ).run(mode, reason, actor);
      return previous;
    })
    .immediate();
}
