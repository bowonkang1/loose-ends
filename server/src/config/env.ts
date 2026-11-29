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
    // Dedicated directory watched for new record files (inside the repo, only inbox/ is allowed).
    INBOX_DIR: z.string().min(1).default('inbox'),
    INBOX_WATCH: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
    DEMO_DATASET: z.string().regex(/^[a-z0-9-]+$/).default('noa-lindqvist'),
    // Browser origins allowed to send mutations (the Vite dev client).
    CLIENT_ORIGINS: z
      .string()
      .default('http://127.0.0.1:5173,http://localhost:5173')
      .transform((v) => v.split(',').map((o) => o.trim()).filter(Boolean))
      .pipe(z.array(z.url()).min(1)),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

    // Agent. Disabled by default; the real provider needs OPENAI_API_KEY. Never logged.
    AGENT_ENABLED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
    AGENT_PROVIDER: z.enum(['openai', 'mock']).default('openai'),
    OPENAI_API_KEY: optionalString,
    OPENAI_MODEL: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).default('gpt-5.4-mini')),
    // gpt-5.4-mini rejects function tools with reasoning_effort other than 'none' on Chat Completions.
    AGENT_REASONING_EFFORT: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'default']).default('none'),
    AGENT_BATCH_SIZE: z.coerce.number().int().min(1).max(25).default(5),
    // A record listing several plans needs a search and a create per plan.
    AGENT_MAX_TURNS_PER_RECORD: z.coerce.number().int().min(1).max(60).default(24),
    AGENT_MAX_MODEL_REQUESTS: z.coerce.number().int().min(1).max(500).default(80),
    AGENT_MAX_TOOL_CALLS: z.coerce.number().int().min(1).max(1000).default(150),
    // Whose intentions are tracked. Unset: taken from the demo dataset's manifest.
    AGENT_OWNER_NAME: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).max(200).optional()),
    AGENT_OWNER_EMAIL: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(3).max(320).optional()),
    AGENT_MAX_RUNTIME_MS: z.coerce.number().int().min(1_000).max(25 * 60_000).default(4 * 60_000),
    AGENT_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(10 * 60_000).default(60_000),
    AGENT_MAX_TOKENS: z.coerce.number().int().min(1_000).max(5_000_000).default(250_000),
    AGENT_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(256).max(64_000).default(4_000),
    AGENT_MAX_COST_USD: z.coerce.number().min(0).max(100).default(0.5),
    // Optional cap on the estimated cost of ALL runs recorded in the database (unset: no cumulative cap).
    AGENT_TOTAL_BUDGET_USD: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().min(0).max(1000).optional()),
    // Estimated spend from other databases that counts toward AGENT_TOTAL_BUDGET_USD (runs spread over several databases).
    AGENT_BUDGET_PRIOR_SPEND_USD: z.coerce.number().min(0).max(1000).default(0),
    // Ask the model for a coverage review of every item in a record before finishing it.
    AGENT_COVERAGE_REVIEW: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
    // Estimated costs are multiplied by this before comparison with AGENT_TOTAL_BUDGET_USD (estimates can be off).
    AGENT_COST_SAFETY_MARGIN: z.coerce.number().min(1).max(3).default(1.1),
    // Existing intentions retrieved automatically for each record as context (0 disables).
    AGENT_CONTEXT_CANDIDATES: z.coerce.number().int().min(0).max(10).default(6),
    // Bounded runs one wake-up may chain when a run stopped for budget or time reasons.
    AGENT_MAX_RUNS_PER_DRAIN: z.coerce.number().int().min(1).max(50).default(10),
    // USD per million tokens. Defaults are gpt-5.4-mini list prices; check OpenAI's pricing page.
    AGENT_PRICE_INPUT_PER_MTOK: z.coerce.number().min(0).default(0.75),
    AGENT_PRICE_OUTPUT_PER_MTOK: z.coerce.number().min(0).default(4.5),
    AGENT_STALE_AFTER_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
    // Fixed "now" for staleness (ISO-8601); unset means the real clock.
    AGENT_REVIEW_TIME: z.preprocess((v) => (v === '' ? undefined : v), z.iso.datetime({ offset: true }).optional()),
    AGENT_TRACE_FILES: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),

    // Planned sponsor integrations (not used yet).
    TREG_API_KEY: optionalString,
    GRAPHIFY_API_KEY: optionalString,
  })
  .refine((env) => env.ALLOW_REMOTE_ACCESS || isLoopbackHost(env.HOST), {
    path: ['HOST'],
    message: 'must be a loopback address (127.0.0.1, ::1, localhost) unless ALLOW_REMOTE_ACCESS=true',
  })
  .refine(
    (env) => env.ALLOW_REMOTE_ACCESS || env.CLIENT_ORIGINS.every((o) => isLoopbackHost(new URL(o).hostname.replace(/^\[|\]$/g, ''))),
    { path: ['CLIENT_ORIGINS'], message: 'must be loopback origins unless ALLOW_REMOTE_ACCESS=true' },
  );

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
