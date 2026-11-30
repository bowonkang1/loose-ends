import { describe, expect, it } from 'vitest';
import type { AgentStatus } from '../api.ts';
import { exampleReadingLine, exampleRestNotice } from './demo-notice.ts';

const status = (patch: Partial<AgentStatus>): AgentStatus =>
  ({
    configured: true,
    enabled: true,
    state: 'idle',
    control: { mode: 'active', reason: null, actor: 'user', updatedAt: 't' },
    providerMode: 'openai',
    ...patch,
  }) as AgentStatus;

describe('example rest notice', () => {
  it('points at Activity only while reading is active', () => {
    expect(exampleRestNotice(4, status({}))).toContain('Watch Activity');
  });

  it('does not claim a reading while paused or stopped', () => {
    expect(exampleRestNotice(4, status({ state: 'paused', control: { mode: 'paused', reason: null, actor: 'user', updatedAt: 't' } }))).toContain(
      'Reading is paused',
    );
    expect(exampleRestNotice(4, status({ state: 'stopped', control: { mode: 'stopped', reason: null, actor: 'user', updatedAt: 't' } }))).toContain(
      'Reading is stopped',
    );
    expect(exampleReadingLine(status({ state: 'stopped', control: { mode: 'stopped', reason: null, actor: 'user', updatedAt: 't' } }))).toContain(
      'They wait',
    );
  });
});
