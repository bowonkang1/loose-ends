import type { AddressInfo } from 'node:net';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, errorHandler } from '../src/app.ts';
import { parseEnv } from '../src/config/env.ts';
import { PublicError } from '../src/lib/errors.ts';
import { summarizeError } from '../src/lib/log.ts';
import { startServer } from '../src/server.ts';
import { freshDb } from './helpers.ts';

const SECRET = 'Alex owes $500, key sk-test-ABCDEFGHIJKLMNOPQRSTUV';

afterEach(() => vi.restoreAllMocks());

function captureConsoleError() {
  const lines: string[] = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  });
  return lines;
}

describe('local-only network access', () => {
  it('defaults to loopback and refuses other addresses without an explicit opt-in', () => {
    expect(parseEnv({}).HOST).toBe('127.0.0.1');
    for (const HOST of ['0.0.0.0', '192.168.1.20', '::']) {
      expect(() => parseEnv({ HOST })).toThrow(/HOST: must be a loopback address/);
    }
    for (const HOST of ['localhost', '::1', '127.0.0.2']) expect(parseEnv({ HOST }).HOST).toBe(HOST);
    expect(parseEnv({ HOST: '0.0.0.0', ALLOW_REMOTE_ACCESS: 'true' }).HOST).toBe('0.0.0.0');
  });

  it('binds the server to the configured loopback address', async () => {
    const db = freshDb();
    const server = await startServer(createApp({ db }), { host: '127.0.0.1', port: 0 });
    try {
      expect((server.address() as AddressInfo).address).toBe('127.0.0.1');
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  });
});

describe('sensitive error logging', () => {
  function appThrowing(err: unknown) {
    const app = express();
    app.get('/api/boom', () => {
      throw err;
    });
    app.use(errorHandler);
    return app;
  }

  it('never returns or logs the message or stack text of unexpected errors', async () => {
    const lines = captureConsoleError();
    const res = await request(appThrowing(new Error(SECRET))).get('/api/boom?q=QUERYTOKEN7731');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Internal server error', errorId: expect.stringMatching(/^err_/) });
    const logged = lines.join('\n');
    expect(logged).toContain(res.body.errorId);
    expect(logged).toContain('/api/boom');
    expect(logged).not.toContain('Alex');
    expect(logged).not.toContain('sk-test');
    expect(logged).not.toContain('QUERYTOKEN7731');
  });

  it('drops the message line from stack traces but keeps frames and safe codes', () => {
    const err = Object.assign(new Error(SECRET), { code: 'SQLITE_CONSTRAINT_CHECK' });
    const summary = summarizeError(err, { includeFrames: true });
    expect(summary.code).toBe('SQLITE_CONSTRAINT_CHECK');
    expect(summary.frames?.length).toBeGreaterThan(0);
    expect(JSON.stringify(summary)).not.toContain('Alex');

    const unsafeCode = Object.assign(new Error('x'), { code: SECRET });
    expect(summarizeError(unsafeCode).code).toBeUndefined();
  });

  it('passes through PublicError messages, which are content-free by contract', async () => {
    const res = await request(appThrowing(new PublicError(422, 'excerpt_not_found', 'excerpt does not occur in record rec_1'))).get('/api/boom');
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ error: 'excerpt does not occur in record rec_1', code: 'excerpt_not_found' });
  });

  it('answers malformed JSON with a generic 400 and logs none of the body', async () => {
    const lines = captureConsoleError();
    const db = freshDb();
    const res = await request(createApp({ db }))
      .post('/api/health')
      .set('Content-Type', 'application/json')
      .send(`{"note": "${SECRET}"`);
    db.close();

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid JSON body');
    expect(JSON.stringify(res.body)).not.toContain('Alex');
    expect(lines.join('\n')).not.toContain('Alex');
  });

  it('keeps configured values out of configuration errors', () => {
    expect(() => parseEnv({ PORT: SECRET })).toThrow(/PORT/);
    try {
      parseEnv({ PORT: SECRET });
    } catch (err) {
      expect(String((err as Error).message)).not.toContain('Alex');
    }
  });
});
