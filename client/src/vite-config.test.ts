import { describe, expect, it } from 'vitest';
import config from '../vite.config.ts';

describe('vite config', () => {
  it('binds dev and preview servers to loopback only', () => {
    expect(config.server?.host).toBe('127.0.0.1');
    expect(config.preview?.host).toBe('127.0.0.1');
  });

  it('proxies the API to a loopback target by default', () => {
    const proxy = config.server?.proxy as Record<string, { target: string }>;
    expect(proxy['/api']?.target).toBe('http://127.0.0.1:3001');
  });
});
