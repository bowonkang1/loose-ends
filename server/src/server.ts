import type { Server } from 'node:http';
import type { Express } from 'express';

/** Listen on an explicit host (never the all-interfaces default). Resolves once bound. */
export function startServer(app: Express, { host, port }: { host: string; port: number }): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host);
    server.once('listening', () => resolve(server));
    server.once('error', reject);
  });
}
