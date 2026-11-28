import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { PublicError } from '../lib/errors.ts';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// Empty strings in .env (e.g. `OPENAI_API_KEY=`) are treated as unset.
const optionalString = z.preprocess((v) => (v === '' ? undefined : v), z.string().optional());

export function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host);
}

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().min(1).default('127.0.0.1'),
    // Binding beyond loopback exposes personal records to the network; require an explicit opt-in.
    ALLOW_REMOTE_ACCESS: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    DATABASE_PATH: z.string().min(1).default('server/data/loose-ends.db'),
    TRACE_DIR: z.string().min(1).default('traces/private'),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

    // Agent reasoning (not used yet). Optional so the foundation runs without credentials.
    OPENAI_API_KEY: optionalString,
    OPENAI_MODEL: optionalString,

    // Planned sponsor integrations (not used yet).
    TREG_API_KEY: optionalString,
    GRAPHIFY_API_KEY: optionalString,
  })
  .refine((env) => env.ALLOW_REMOTE_ACCESS || isLoopbackHost(env.HOST), {
    path: ['HOST'],
    message: 'must be a loopback address (127.0.0.1, ::1, localhost) unless ALLOW_REMOTE_ACCESS=true',
  });

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    // Field names and rule descriptions only; never the configured values (they may be secrets).
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new PublicError(500, 'invalid_config', `Invalid environment configuration:\n${issues}`);
  }
  return result.data;
}

/** Resolve a configured path against the repository root unless it is already absolute. */
export function resolveFromRoot(p: string): string {
  return p === ':memory:' || path.isAbsolute(p) ? p : path.join(REPO_ROOT, p);
}

let cached: Env | undefined;

/** Load `.env` from the repo root (if present) and validate process.env once. */
export function loadEnv(): Env {
  if (cached) return cached;
  const envFile = path.join(REPO_ROOT, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  cached = parseEnv(process.env);
  return cached;
}
