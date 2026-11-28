import { createApp } from './app.ts';
import { loadEnv, resolveFromRoot } from './config/env.ts';
import { migrate, openDatabase } from './db/connection.ts';
import { logError } from './lib/log.ts';
import { startServer } from './server.ts';

// Default handlers would print full error messages, which may contain record content.
process.on('uncaughtException', (err) => {
  logError('process', err);
  process.exit(1);
});
process.on('unhandledRejection', (err) => {
  logError('process', err);
  process.exit(1);
});

const env = loadEnv();
const db = openDatabase(resolveFromRoot(env.DATABASE_PATH));
const applied = migrate(db);
if (applied.length) console.log(`[db] applied migrations: ${applied.join(', ')}`);

const server = await startServer(createApp({ db }), { host: env.HOST, port: env.PORT });
console.log(`[server] Loose Ends API listening on http://${env.HOST}:${env.PORT}`);

function shutdown(signal: string) {
  console.log(`[server] ${signal} received, shutting down`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
