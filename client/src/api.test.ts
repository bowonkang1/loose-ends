import { describe, expect, it, vi } from 'vitest';
import { fetchHealth } from './api.ts';

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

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
