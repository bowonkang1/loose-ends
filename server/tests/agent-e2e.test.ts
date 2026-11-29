import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/connection.ts';
import { resolveInboxDir, startInboxWatcher } from '../src/sources/inbox.ts';
import { call, conversation, makeAgent, toolEvents } from './support/agent-harness.ts';
import { freshDb } from './helpers.ts';

/*
 * End to end with a SCRIPTED MOCK model (no AI reasoning): a file dropped into
 * the inbox wakes the agent, which claims the record, runs the tools the
 * script selects through the gateway, verifies and acknowledges, all without
 * an API call or any human step.
 */

let root: string;
let db: Db;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'loose-ends-e2e-'));
  mkdirSync(path.join(root, 'repo'));
  db = freshDb();
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const drop = (inbox: string, name: string, record: unknown) => {
  writeFileSync(path.join(inbox, `${name}.tmp`), JSON.stringify(record));
  renameSync(path.join(inbox, `${name}.tmp`), path.join(inbox, name));
};

async function until<T>(fn: () => T | undefined, ms = 5_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > ms) throw new Error('timed out');
    await sleep(20);
  }
}

describe('inbox → trigger → claim → model tools → gateway → database → verification', () => {
  it('handles a conditional intention across three dropped files with no human step', async () => {
    let originRecord = '';
    const script = conversation((v) => {
      const text = v.focus.untrusted_content;
      if (text.includes('Once')) originRecord = v.focusId;
      if (v.turn === 1) return [call('read_record', { recordId: v.focusId }), call('search_intentions', { query: 'vet appointment Biscuit' })];
      const match = v.results[1]!.result.matches[0];
      if (text.includes('Once')) {
        if (v.turn === 2) return [call('create_intention', { title: 'Book a vet appointment for Biscuit', category: 'conditional_intention', ownerRole: 'owner_will_act', timing: 'conditional_future', establishedBy: 'the owner will act once the condition holds', conditions: ['the vaccination records arrive'], originRecordId: v.focusId, originExcerpt: "I'll book Biscuit's vet appointment", reason: 'conditional plan' })];
        return 'Created a conditional intention (waiting).';
      }
      if (text.includes('records are attached')) {
        if (v.turn === 2) return [call('update_intention', { intentionId: match.id, expectedStatus: 'waiting', reason: 'records arrived', evidence: [{ recordId: v.focusId, relation: 'condition_met', statedAs: 'reported_fact', excerpt: 'vaccination records are attached', conditionId: match.conditions[0].id }], transition: { toStatus: 'ready', basedOnEvidenceIndex: 0, nextAction: { title: "Call the clinic to book Biscuit's appointment", supportRecordId: originRecord, supportExcerpt: "I'll book Biscuit's vet appointment" } } })];
        // A redundant explicit request is deduplicated: the ready transition already created the task.
        if (v.turn === 3) return [call('create_followup_task', { intentionId: match.id, title: "Call the clinic to book Biscuit's appointment", basedOnRecordId: v.focusId, reason: 'prerequisite met' })];
        if (v.turn === 4) return [call('verify_result', {})];
        return 'Prerequisite met: ready, one local task.';
      }
      if (v.turn === 2) return [call('update_intention', { intentionId: match.id, expectedStatus: 'ready', reason: 'booked', evidence: [{ recordId: v.focusId, relation: 'completes', excerpt: "Biscuit's appointment is booked" }], transition: { toStatus: 'completed', basedOnEvidenceIndex: 0 } })];
      return 'Completion refused: the source is not reliable enough.';
    });
    const { port, runtime, trigger } = makeAgent(db, script);
    port.onRecordsQueued(async (reason) => {
      await runtime.drain(reason);
    });
    const inbox = resolveInboxDir(path.join(root, 'inbox'), path.join(root, 'repo'));
    const watcher = startInboxWatcher(db, { dir: inbox, displayDir: 'inbox', stabilityMs: 50, onIngested: () => trigger.notify('inbox') });
    await watcher.ready;
    const statusOf = () => (db.prepare('SELECT status FROM intentions').get() as { status: string } | undefined)?.status;
    const runs = () => (db.prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE status != 'running'").get() as { n: number }).n;
    try {
      drop(inbox, 'a.json', { sourceType: 'note', sourceRef: 'inbox:vet-1', occurredAt: '2026-11-02T08:00:00-08:00', content: "Once the shelter sends the vaccination records, I'll book Biscuit's vet appointment." });
      await until(() => (runs() >= 1 ? true : undefined));
      expect(statusOf()).toBe('waiting');

      drop(inbox, 'b.json', { sourceType: 'email', sourceRef: 'inbox:vet-2', occurredAt: '2026-11-05T10:00:00-08:00', content: 'Hi! Biscuit’s vaccination records are attached. — the shelter' });
      await until(() => (runs() >= 2 ? true : undefined));
      expect(statusOf()).toBe('ready');
      expect(db.prepare('SELECT status, action_kind FROM tasks').all()).toEqual([{ status: 'proposed', action_kind: 'local' }]);

      // Inbox files have unknown reliability: they can inform but not close an intention.
      drop(inbox, 'c.json', { sourceType: 'note', sourceRef: 'inbox:vet-3', occurredAt: '2026-11-06T09:00:00-08:00', content: "Biscuit's appointment is booked for Tuesday at 10." });
      await until(() => (runs() >= 3 ? true : undefined));
      expect(statusOf()).toBe('ready');
      expect(db.prepare('SELECT status FROM tasks').all()).toEqual([{ status: 'proposed' }]);
      const refusal = db.prepare("SELECT output_json FROM tool_events WHERE tool_name = 'update_intention' ORDER BY rowid DESC LIMIT 1").get() as { output_json: string };
      expect(JSON.parse(refusal.output_json)).toEqual({ error: 'insufficient_reliability' });

      const all = db.prepare('SELECT id, trigger, status, outcome, provider_mode AS mode FROM agent_runs ORDER BY rowid').all() as { id: string }[];
      expect(all).toMatchObject([
        { trigger: 'file_watch', status: 'succeeded', outcome: 'completed', mode: 'mock' },
        { trigger: 'file_watch', status: 'succeeded', outcome: 'completed', mode: 'mock' },
        { trigger: 'file_watch', status: 'succeeded', outcome: 'completed', mode: 'mock' },
      ]);
      expect(toolEvents(db, all[1]!.id).map((e) => e.tool)).toEqual(['read_record', 'search_intentions', 'update_intention', 'create_followup_task', 'verify_result']);
      expect(db.prepare("SELECT COUNT(*) AS n FROM record_queue WHERE status = 'processed'").get()).toEqual({ n: 3 });
    } finally {
      await watcher.close();
      await trigger.close();
    }
  });
});
