import { loadEnv, resolveFromRoot } from '../config/env.ts';
import { getSchemaVersion, migrate, openDatabase } from './connection.ts';

const env = loadEnv();
const dbPath = resolveFromRoot(env.DATABASE_PATH);
const db = openDatabase(dbPath);
const applied = migrate(db);
console.log(
  applied.length
    ? `Applied migrations ${applied.join(', ')} to ${dbPath}`
    : `Schema already at v${getSchemaVersion(db)} (${dbPath})`,
);
db.close();
