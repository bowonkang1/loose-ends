import type { AgentStatus } from '../api.ts';

/** What “Show the rest” should say from the persisted control state. Delivery itself is unchanged. */
export function exampleRestNotice(added: number, status: AgentStatus | null): string {
  const addedLine = `Added the remaining example notes (${added}), in order.`;
  if (!status?.configured) return `${addedLine} Reading is off, so they are waiting.`;
  if (status.providerMode === 'mock') return `${addedLine} Practice mode will not interpret them.`;
  if (status.control.mode === 'stopped' || status.state === 'stopped') {
    return `${addedLine} Reading is stopped, so they are waiting.`;
  }
  if (status.control.mode === 'paused' || status.state === 'paused' || status.state === 'pausing') {
    return `${addedLine} Reading is paused, so they are waiting.`;
  }
  return `${addedLine} Watch Activity for what the reading actually changes.`;
}

export function exampleReadingLine(status: AgentStatus): string {
  if (!status.configured) {
    return 'Reading is off. Example notes can still be added. They wait until reading is turned on in Activity.';
  }
  if (status.providerMode === 'mock') {
    return 'Practice mode is on. Notes can be marked read, but I am not interpreting plans.';
  }
  if (status.control.mode === 'stopped' || status.state === 'stopped') {
    return 'Reading is stopped. Example notes can still be added. They wait until you start reading again in Activity.';
  }
  if (status.control.mode === 'paused' || status.state === 'paused' || status.state === 'pausing') {
    return 'Reading is paused. Example notes can still be added. They wait until you keep reading in Activity.';
  }
  return 'I will read the next notes. This story is still an example — not your mail or calendar.';
}
