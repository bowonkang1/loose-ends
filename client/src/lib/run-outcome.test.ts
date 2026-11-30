import { describe, expect, it } from 'vitest';
import { outcomeFromRun, readableSummary } from './run-outcome.ts';

const empty = { status: 'succeeded', changes: { transitions: [], evidence: [], proposals: [] }, toolEvents: [] };

describe('outcomeFromRun', () => {
  it('does not claim a change when none was recorded', () => {
    expect(outcomeFromRun(empty)).toBe('No plan change recorded.');
  });

  it('counts only persisted transitions, tasks, and proposals', () => {
    expect(
      outcomeFromRun({
        status: 'succeeded',
        changes: {
          transitions: [
            { fromStatus: null, actor: 'agent' },
            { fromStatus: 'waiting', actor: 'agent' },
            { fromStatus: 'ready', actor: 'user' },
          ],
          evidence: [{}],
          proposals: [{}],
        },
        toolEvents: [
          { tool: 'create_followup_task', status: 'succeeded' },
          { tool: 'create_followup_task', status: 'failed' },
          { tool: 'search_intentions', status: 'succeeded' },
        ],
      }),
    ).toBe('I opened 1 plan · I updated 1 plan · I added 1 follow-up · Asked you to confirm 1 change.');
  });

  it('reports a linked note when the plan status did not change', () => {
    expect(
      outcomeFromRun({
        status: 'succeeded',
        changes: { transitions: [], evidence: [{}], proposals: [] },
        toolEvents: [],
      }),
    ).toBe('Linked 1 note.');
  });
});

describe('readableSummary', () => {
  it('hides internal identifiers', () => {
    expect(readableSummary('linked rec_abc as mentions', 'Open the note')).toBe('Open the note');
    expect(readableSummary('Registration opened.', 'Open the note')).toBe('Registration opened.');
  });
});
