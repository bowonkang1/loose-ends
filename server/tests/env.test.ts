import { describe, expect, it } from 'vitest';
import { parseEnv } from '../src/config/env.ts';

describe('parseEnv', () => {
  it('applies defaults and requires no credentials', () => {
    const env = parseEnv({});
    expect(env.PORT).toBe(3001);
    expect(env.HOST).toBe('127.0.0.1');
    expect(env.TRACE_DIR).toBe('traces/private');
    expect(env.NODE_ENV).toBe('development');
    expect(env.OPENAI_API_KEY).toBeUndefined();
  });

  it('coerces PORT and treats empty strings as unset', () => {
    const env = parseEnv({ PORT: '4000', OPENAI_API_KEY: '' });
    expect(env.PORT).toBe(4000);
    expect(env.OPENAI_API_KEY).toBeUndefined();
  });

  it('rejects invalid values with a readable message', () => {
    expect(() => parseEnv({ PORT: 'not-a-port' })).toThrow(/PORT/);
    expect(() => parseEnv({ NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });
});
