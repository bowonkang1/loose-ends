import { describe, expect, it, vi } from 'vitest';
import { decideProposal, emergencyStopAgent, fetchAgentStatus, fetchHealth, pauseAgent, resumeAgent } from './api.ts';
import { href, parseHash } from './lib/route.ts';

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function captured(fake: ReturnType<typeof vi.fn>): [string, RequestInit] {
  const call = fake.mock.calls.at(-1);
  if (!call) throw new Error('fetch was not called');
  return [String(call[0]), (call[1] ?? {}) as RequestInit];
}

describe('fetchHealth', () => {
  it('calls the proxied API path and returns the body', async () => {
    const fake = vi.fn(async () => jsonResponse({ status: 'ok' }));
    await expect(fetchHealth(fake as unknown as typeof fetch)).resolves.toMatchObject({ status: 'ok' });
    expect(fake).toHaveBeenCalledWith('/api/health', expect.anything());
  });

  it('returns degraded bodies from 503 responses', async () => {
    const fake = async () => jsonResponse({ status: 'degraded' }, 503);
    await expect(fetchHealth(fake as typeof fetch)).resolves.toMatchObject({ status: 'degraded' });
  });

  it('throws on other HTTP errors', async () => {
    const fake = async () => new Response('bad gateway', { status: 502 });
    await expect(fetchHealth(fake as typeof fetch)).rejects.toThrow(/502/);
  });
});

describe('mutations', () => {
  it('sends JSON even when the body is empty', async () => {
    const fake = vi.fn(async () => jsonResponse({ ok: true, control: {} }));
    await pauseAgent(undefined, fake as unknown as typeof fetch);
    const [url, init] = captured(fake);
    expect(url).toBe('/api/agent/control/pause');
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{}');
    expect(init.headers).toBeInstanceOf(Headers);
    expect((init.headers as Headers).get('Content-Type')).toBe('application/json');
  });

  it('acknowledges emergency stop on resume', async () => {
    const fake = vi.fn(async () => jsonResponse({ ok: true, control: {} }));
    await resumeAgent(true, fake as unknown as typeof fetch);
    const [, init] = captured(fake);
    expect(JSON.parse(String(init.body))).toEqual({ acknowledgeEmergencyStop: true });
  });

  it('surfaces stale_proposal as an ApiError', async () => {
    const fake = async () => jsonResponse({ error: 'stale', code: 'stale_proposal' }, 409);
    await expect(decideProposal('prp_1', 'approve', undefined, fake as typeof fetch)).rejects.toMatchObject({
      code: 'stale_proposal',
      status: 409,
    });
  });

  it('always enables emergency stop through the control endpoint', async () => {
    const fake = vi.fn(async () => jsonResponse({ ok: true, control: { mode: 'stopped' } }));
    await emergencyStopAgent(undefined, fake as unknown as typeof fetch);
    expect(captured(fake)[0]).toBe('/api/agent/control/emergency-stop');
  });
});

describe('fetchAgentStatus', () => {
  it('reads the status path', async () => {
    const fake = vi.fn(async () => jsonResponse({ configured: false, state: 'not_configured' }));
    await expect(fetchAgentStatus(fake as unknown as typeof fetch)).resolves.toMatchObject({ state: 'not_configured' });
  });
});

describe('hash routes', () => {
  it('round-trips proposal and run deep links', () => {
    expect(parseHash('#/proposals?status=pending')).toEqual({ name: 'proposals', status: 'pending' });
    expect(parseHash(href({ name: 'proposals', status: 'pending' }))).toEqual({ name: 'proposals', status: 'pending' });
    expect(parseHash(href({ name: 'run', id: 'run_abc' }))).toEqual({ name: 'run', id: 'run_abc' });
    expect(parseHash('#/intentions/int_1')).toEqual({ name: 'intention', id: 'int_1' });
    expect(parseHash('#/add')).toEqual({ name: 'compose' });
    expect(parseHash('#/example')).toEqual({ name: 'guide' });
    expect(parseHash('#/follow-ups')).toEqual({ name: 'tasks' });
  });
});
