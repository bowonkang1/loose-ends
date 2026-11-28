import { Router } from 'express';
import type { Db } from '../db/connection.ts';
import { getSchemaVersion } from '../db/connection.ts';
import { LATEST_SCHEMA_VERSION } from '../db/migrations/index.ts';

export interface HealthResponse {
  status: 'ok' | 'degraded';
  service: 'loose-ends-server';
  timestamp: string;
  uptimeSeconds: number;
  database: { ok: boolean; schemaVersion: number | null; expectedSchemaVersion: number };
}

export function healthRouter(db: Db): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    let schemaVersion: number | null = null;
    try {
      db.prepare('SELECT 1').get();
      schemaVersion = getSchemaVersion(db);
    } catch {
      schemaVersion = null;
    }
    const dbOk = schemaVersion === LATEST_SCHEMA_VERSION;

    const body: HealthResponse = {
      status: dbOk ? 'ok' : 'degraded',
      service: 'loose-ends-server',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      database: { ok: dbOk, schemaVersion, expectedSchemaVersion: LATEST_SCHEMA_VERSION },
    };
    res.status(dbOk ? 200 : 503).json(body);
  });

  return router;
}
