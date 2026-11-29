import path from 'node:path';
import { createAgentEvents, writeTraceFiles } from './agent/events.ts';
import { createAgentPort } from './agent/port.ts';
import type { AgentRuntime } from './agent/runtime.ts';
import { buildAgentRuntime } from './agent/setup.ts';
import { createApp } from './app.ts';
import { loadEnv, REPO_ROOT, resolveFromRoot } from './config/env.ts';
import { migrate, openDatabase } from './db/connection.ts';
import { logError } from './lib/log.ts';
import { startServer } from './server.ts';
import { createAgentTrigger } from './services/agent-trigger.ts';
import { recoverExpired } from './services/queue.ts';
import { type InboxWatcher, resolveInboxDir, startInboxWatcher } from './sources/inbox.ts';
import { loadSyntheticDataset } from './sources/synthetic.ts';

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

// This server is the only queue worker host, so any claim left by a previous process is abandoned.
const recovered = recoverExpired(db, { all: true });
if (recovered.requeued || recovered.failed) {
  console.log(`[queue] recovered interrupted claims: ${recovered.requeued} requeued, ${recovered.failed} failed`);
}

const trigger = createAgentTrigger();
export const agentPort = createAgentPort(db, trigger);

// The agent wakes automatically whenever records are queued (inbox, API, demo).
const agentEvents = createAgentEvents({ db }); // persisted to the append-only audit trail
let agent: AgentRuntime | null = null;
if (env.AGENT_ENABLED) {
  try {
    let manifestOwner = null;
    try {
      manifestOwner = loadSyntheticDataset(env.DEMO_DATASET).manifest.owner;
    } catch {
      // no demo dataset: the owner must come from AGENT_OWNER_NAME
    }
    agent = buildAgentRuntime(env, db, agentPort, agentEvents, manifestOwner);
    if (env.AGENT_TRACE_FILES) writeTraceFiles(agentEvents, resolveFromRoot(env.TRACE_DIR));
    agentPort.onRecordsQueued(async (reason) => {
      await agent?.drain(reason);
    });
    const status = agent.status();
    console.log(`[agent] enabled: provider=${status.providerMode} model=${status.model}${status.providerMode === 'mock' ? ' (MOCK: scripted, no AI reasoning)' : ''}`);
    // Execution control survives restarts: a paused or stopped agent stays so until the user resumes it.
    if (status.control.mode !== 'active') console.log(`[agent] control mode is '${status.control.mode}' (${status.control.reason ?? 'no reason'}); resume via POST /api/agent/control/resume`);
    else if (agentPort.counts().pending > 0) trigger.notify('startup');
  } catch (err) {
    logError('agent', err);
    console.error('[agent] not started: check AGENT_PROVIDER and OPENAI_API_KEY');
  }
} else {
  console.log('[agent] disabled (set AGENT_ENABLED=true to run it)');
}

let inbox: InboxWatcher | null = null;
if (env.INBOX_WATCH) {
  try {
    const dir = resolveInboxDir(resolveFromRoot(env.INBOX_DIR), REPO_ROOT);
    const displayDir = path.relative(REPO_ROOT, dir).startsWith('..') ? dir : path.relative(REPO_ROOT, dir) || '.';
    inbox = startInboxWatcher(db, { dir, displayDir, onIngested: () => trigger.notify('inbox') });
    await inbox.ready;
    console.log(`[inbox] watching ${displayDir}/ for *.json record files`);
  } catch (err) {
    logError('inbox', err);
    console.error('[inbox] watcher not started; the API and demo endpoints still work');
  }
}

const server = await startServer(
  createApp({
    db,
    trigger,
    inbox: () => inbox?.status() ?? { enabled: false, ready: false, directory: env.INBOX_DIR, lastWatcherError: null },
    demoDatasetName: env.DEMO_DATASET,
    allowedOrigins: new Set(env.CLIENT_ORIGINS),
    allowedHostnames: env.ALLOW_REMOTE_ACCESS ? [env.HOST] : [],
    agent: () => agent,
  }),
  { host: env.HOST, port: env.PORT },
);
console.log(`[server] Loose Ends API listening on http://${env.HOST}:${env.PORT}`);

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] ${signal} received, shutting down`);
  await new Promise((resolve) => server.close(resolve));
  await inbox?.close();
  agent?.shutdown(); // unfinished records are released and resumed after the restart
  await trigger.close();
  db.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
