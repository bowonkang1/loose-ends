import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { type Db, migrate, openDatabase } from '../src/db/connection.ts';
import { LATEST_SCHEMA_VERSION } from '../src/db/migrations/index.ts';

let db: Db | undefined;
afterEach(() => db?.close());

describe('GET /api/health', () => {
  it('reports ok when the schema is current', async () => {
    db = openDatabase(':memory:');
    migrate(db);
    const res = await request(createApp({ db })).get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      service: 'loose-ends-server',
      database: { ok: true, schemaVersion: LATEST_SCHEMA_VERSION, expectedSchemaVersion: LATEST_SCHEMA_VERSION },
    });
  });

  it('reports degraded when migrations have not run', async () => {
    db = openDatabase(':memory:');
    const res = await request(createApp({ db })).get('/api/health');

    expect(res.status).toBe(503);
    expect(res.body.status).toBe('degraded');
  });

  it('returns JSON 404 for unknown API routes', async () => {
    db = openDatabase(':memory:');
    const res = await request(createApp({ db })).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Not found' });
  });
});
