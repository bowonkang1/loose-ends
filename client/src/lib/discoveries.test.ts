import { describe, expect, it } from 'vitest';
import { buildDiscoveries, laterMentions, planHeadline } from './discoveries.ts';
import type { IntentionDetail } from '../api.ts';

const detail = {
  id: 'int_1',
  title: 'Call Kestrel Imaging to schedule MRI once insurance pre-authorizes it',
  status: 'ready',
  conditions: [{ id: 'c1', description: 'insurance pre-authorizes the MRI', status: 'met', resolvedAt: 't' }],
  evidence: [
    { id: 'ev1', recordId: 'r2', relation: 'condition_met', conditionId: 'c1', excerpt: 'Cobalt Mutual approved the MRI.', confidence: null, createdAt: '2026-01-02' },
  ],
  transitions: [
    { id: 'tr1', fromStatus: 'waiting', toStatus: 'ready', reason: 'condition met', actor: 'agent', evidenceLinkId: 'ev1', agentRunId: 'run', createdAt: '2026-01-02' },
  ],
  tasks: [{ id: 't1', intentionId: 'int_1', title: 'Call Kestrel Imaging to schedule the MRI', detail: null, status: 'proposed', actionKind: 'local', requiresApproval: 0, approvedAt: null, createdAt: 't', updatedAt: 't' }],
} as unknown as IntentionDetail;

describe('discoveries', () => {
  it('uses the next action, not the long title, when ready', () => {
    expect(planHeadline(detail, detail.tasks[0]).primary).toBe('Call Kestrel Imaging to schedule the MRI');
    expect(planHeadline(detail, detail.tasks[0]).kind).toBe('do');
  });

  it('builds a change card from a persisted transition', () => {
    const [card] = buildDiscoveries([detail], [], (id) => `#/${id}`, (id) => `#/p/${id}`);
    expect(card?.changed).toBe('Still waiting → Ready now');
    expect(card?.headline).toBe('Call Kestrel Imaging to schedule the MRI');
    expect(card?.fromLabel).toBe('Still waiting');
    expect(card?.toLabel).toBe('Ready now');
    expect(card?.why).toBe('Cobalt Mutual approved the MRI.');
    expect(card?.next).toBe('Call Kestrel Imaging to schedule the MRI');
    expect(card?.nextKind).toBe('do');
  });

  it('skips the origin transition so Home is not a lifecycle dump', () => {
    const withOrigin = {
      ...detail,
      transitions: [
        { id: 'tr0', fromStatus: null, toStatus: 'waiting', reason: 'created', actor: 'agent', evidenceLinkId: null, agentRunId: 'run', createdAt: '2026-01-01' },
        ...detail.transitions,
      ],
    } as unknown as IntentionDetail;
    const cards = buildDiscoveries([withOrigin], [], (id) => `#/${id}`, (id) => `#/p/${id}`);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.changed).toBe('Still waiting → Ready now');
  });

  it('surfaces a later mention without treating the plan as done', () => {
    const withMention = {
      ...detail,
      evidence: [
        ...detail.evidence,
        {
          id: 'ev2',
          recordId: 'r3',
          relation: 'mentions',
          conditionId: null,
          excerpt: 'MRI is complete. Follow-up with Dr. Voss in 2 weeks.',
          confidence: null,
          createdAt: '2026-01-03',
        },
      ],
    } as unknown as IntentionDetail;
    const later = laterMentions(withMention);
    expect(later).toHaveLength(1);
    expect(later[0]?.excerpt).toContain('MRI is complete');
  });
});
