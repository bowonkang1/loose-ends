export interface HealthResponse {
  status: 'ok' | 'degraded';
  service: string;
  timestamp: string;
  uptimeSeconds: number;
  database: { ok: boolean; schemaVersion: number | null; expectedSchemaVersion: number };
}

export interface ControlState {
  mode: 'active' | 'paused' | 'stopped';
  reason: string | null;
  actor: 'user' | 'system';
  updatedAt: string;
}

export interface BudgetUsage {
  modelRequests: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface AgentRuntimeStatus {
  configured: true;
  enabled: boolean;
  state: 'running' | 'pausing' | 'idle' | 'paused' | 'stopped' | 'blocked';
  control: ControlState;
  blockedReason: string | null;
  providerMode: string;
  model: string;
  activeRunId: string | null;
  activeRun: {
    runId: string;
    startedAt: string;
    recordIds: string[];
    currentRecordId: string | null;
    counts: { processed: number; failed: number; released: number };
    usage: BudgetUsage;
    limits: { maxCostUsd: number; maxTokens: number };
  } | null;
  queue: Record<string, number>;
  limits: {
    batchSize: number;
    maxTurnsPerRecord: number;
    maxModelRequests: number;
    maxToolCalls: number;
    maxTokens: number;
    maxCostUsd: number;
  };
  totalBudget: {
    capUsd: number | null;
    spentUsd: number;
    priorSpendUsd: number;
    safetyMargin: number;
    remainingUsd: number | null;
  };
}

export interface AgentUnconfiguredStatus {
  configured: false;
  enabled: false;
  state: 'not_configured';
  control: ControlState;
  queue: Record<string, number>;
}

export type AgentStatus = AgentRuntimeStatus | AgentUnconfiguredStatus;

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export type IntentionStatus =
  | 'active'
  | 'waiting'
  | 'ready'
  | 'completed'
  | 'postponed'
  | 'superseded'
  | 'withdrawn'
  | 'unknown'
  | 'conflicted';

export interface IntentionSummary {
  id: string;
  title: string;
  description: string | null;
  status: IntentionStatus;
  confidence: number | null;
  dueAt: string | null;
  postponedUntil: string | null;
  supersededBy: string | null;
  lastEvidenceAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConditionRow {
  id: string;
  description: string;
  status: 'unknown' | 'unmet' | 'met' | 'failed';
  resolvedAt: string | null;
}

export interface EvidenceRow {
  id: string;
  recordId: string;
  relation: string;
  conditionId: string | null;
  excerpt: string;
  confidence: number | null;
  createdAt: string;
}

export interface TransitionRow {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  reason: string | null;
  actor: string;
  evidenceLinkId: string | null;
  agentRunId: string | null;
  createdAt: string;
}

export interface TaskRow {
  id: string;
  intentionId: string;
  title: string;
  detail: string | null;
  status: string;
  actionKind: string;
  requiresApproval: number | boolean;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IntentionDetail extends IntentionSummary {
  conditions: ConditionRow[];
  evidence: EvidenceRow[];
  transitions: TransitionRow[];
  tasks: TaskRow[];
}

export interface RecordSummary {
  id: string;
  sourceType: string;
  sourceRef: string;
  title: string | null;
  author: string | null;
  occurredAt: string | null;
  ingestedAt: string;
  reliability: string;
  isSynthetic: boolean;
  trusted: { adapter: string; provenance: Record<string, unknown> | null };
  queue: { status: string; attempts: number } | null;
}

export interface StoredRecord extends RecordSummary {
  content: string;
  contentHash: string;
  untrusted: { metadata: Record<string, unknown> };
}

export interface ProposalRow {
  id: string;
  intentionId: string;
  agentRunId: string | null;
  recordId: string;
  fromStatus: string;
  toStatus: string;
  relation: string;
  excerpt: string;
  rationale: string;
  supersededBy: string | null;
  basedOnTransitionId: string | null;
  status: 'pending' | 'applied' | 'rejected' | 'stale';
  createdAt: string;
  decidedAt: string | null;
  decidedBy: 'user' | null;
  decisionNote: string | null;
  appliedTransitionId: string | null;
}

export interface ProposalDetail extends ProposalRow {
  intention: { id: string; title: string; status: string } | null;
  record: {
    id: string;
    sourceType: string;
    sourceRef: string;
    reliability: string;
    adapter: string;
  } | null;
}

export interface AgentRunSummary {
  id: string;
  trigger: string;
  status: string;
  outcome: string | null;
  stopReason: string | null;
  model: string | null;
  providerMode: string;
  startedAt: string;
  finishedAt: string | null;
  summary: string | null;
  error: string | null;
  recordIds: string[];
  usage: BudgetUsage;
  costUsdEstimate: number | null;
}

export interface AgentRunDetail extends AgentRunSummary {
  records: Array<{
    recordId: string;
    status: string;
    reason: string | null;
    summary: string | null;
    turns: number;
    toolCalls: number;
    verification: unknown;
    finishedAt: string | null;
  }>;
  toolEvents: Array<{
    tool: string;
    status: string;
    decision: string | null;
    recordId: string | null;
    durationMs: number | null;
    input: unknown;
    output: unknown;
    createdAt: string;
  }>;
  changes: {
    transitions: Array<{
      id: string;
      intentionId: string;
      fromStatus: string | null;
      toStatus: string;
      actor: string;
      evidenceLinkId: string | null;
      createdAt: string;
    }>;
    evidence: Array<{
      id: string;
      intentionId: string;
      recordId: string;
      relation: string;
      createdAt: string;
    }>;
    proposals: Array<{ id: string; intentionId: string; toStatus: string; status: string }>;
  };
  events: AgentEvent[];
}

export interface AgentEvent {
  type: string;
  at: string;
  seq?: number;
  runId?: string;
  recordId?: string;
  [key: string]: unknown;
}

export interface IngestionStatus {
  records: { total: number; byAdapter: Record<string, number> };
  queue: Record<string, number>;
  inbox: {
    watcher: { enabled: boolean; ready: boolean; directory: string; lastWatcherError: string | null } | null;
    files: { ingested: number; rejected: number };
    recentFiles: Array<{
      file: string;
      status: string;
      errorCode: string | null;
      recordsTotal: number | null;
      recordsCreated: number | null;
      processedAt: string | null;
    }>;
  };
  demo: { dataset: string; delivered: number; total: number; nextBatch: string | null };
  agentTrigger: {
    runnerRegistered: boolean;
    running: boolean;
    signals: number;
    runs: number;
    lastRunError: string | null;
  };
}

export interface IngestionSummary {
  adapter: string;
  received: number;
  created: number;
  duplicates: number;
  queued: number;
  items: Array<{ index: number; status: string; recordId: string; queued: boolean }>;
}

export const AGENT_EVENT_TYPES = [
  'run_started',
  'records_claimed',
  'record_started',
  'context_retrieved',
  'model_request_started',
  'model_request',
  'model_request_failed',
  'tool_call',
  'intention_created',
  'intention_updated',
  'evidence_linked',
  'task_created',
  'proposal_created',
  'coverage_reviewed',
  'budget_updated',
  'record_finished',
  'run_finished',
  'continuation_scheduled',
  'processing_blocked',
  'budget_exhausted',
  'control_changed',
  'agent_enabled_changed',
  'proposal_decided',
] as const;

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly body: unknown;

  constructor(status: number, message: string, body: unknown, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

type FetchFn = typeof fetch;

async function request<T>(path: string, init: RequestInit = {}, fetchImpl: FetchFn = fetch): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  const method = (init.method ?? 'GET').toUpperCase();
  const mutating = method !== 'GET' && method !== 'HEAD';
  if (mutating && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

  const res = await fetchImpl(path, { ...init, headers });
  const text = await res.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  if (!res.ok) {
    const obj = body && typeof body === 'object' ? (body as { error?: string; code?: string }) : {};
    throw new ApiError(res.status, obj.error ?? `Request failed: HTTP ${res.status}`, body, obj.code);
  }
  return body as T;
}

function mutate<T>(path: string, body: unknown = {}, fetchImpl: FetchFn = fetch) {
  return request<T>(path, { method: 'POST', body: JSON.stringify(body ?? {}) }, fetchImpl);
}

const qs = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') search.set(k, String(v));
  }
  const s = search.toString();
  return s ? `?${s}` : '';
};

/** Fetch backend health. A 503 still carries a valid (degraded) body. */
export async function fetchHealth(fetchImpl: FetchFn = fetch): Promise<HealthResponse> {
  const res = await fetchImpl('/api/health', { headers: { Accept: 'application/json' } });
  if (!res.ok && res.status !== 503) throw new Error(`Health check failed: HTTP ${res.status}`);
  return (await res.json()) as HealthResponse;
}

export const fetchAgentStatus = (fetchImpl?: FetchFn) => request<AgentStatus>('/api/agent/status', {}, fetchImpl);

export const pauseAgent = (reason?: string, fetchImpl?: FetchFn) =>
  mutate<{ ok: true; control: ControlState; activeRunId: string | null }>(
    '/api/agent/control/pause',
    reason ? { reason } : {},
    fetchImpl,
  );

export const resumeAgent = (acknowledgeEmergencyStop?: boolean, fetchImpl?: FetchFn) =>
  mutate<{ ok: true; control: ControlState }>(
    '/api/agent/control/resume',
    acknowledgeEmergencyStop ? { acknowledgeEmergencyStop: true } : {},
    fetchImpl,
  );

export const cancelAgent = (runId?: string, fetchImpl?: FetchFn) =>
  mutate<{ ok: true; cancelledRunId: string | null; control: ControlState }>(
    '/api/agent/control/cancel',
    runId ? { runId } : {},
    fetchImpl,
  );

export const emergencyStopAgent = (reason?: string, fetchImpl?: FetchFn) =>
  mutate<{ ok: true; abortedRunId: string | null; control: ControlState }>(
    '/api/agent/control/emergency-stop',
    reason ? { reason } : {},
    fetchImpl,
  );

export const fetchAgentRuns = (page: { limit?: number; offset?: number } = {}, fetchImpl?: FetchFn) =>
  request<Page<AgentRunSummary>>(`/api/agent/runs${qs(page)}`, {}, fetchImpl);

export const fetchAgentRun = (id: string, fetchImpl?: FetchFn) =>
  request<AgentRunDetail>(`/api/agent/runs/${encodeURIComponent(id)}`, {}, fetchImpl);

export const fetchAgentEvents = (q: { limit?: number; since?: number; runId?: string } = {}, fetchImpl?: FetchFn) =>
  request<{ events: AgentEvent[] }>(`/api/agent/events${qs(q)}`, {}, fetchImpl);

export const fetchIntentions = (q: { status?: string; limit?: number; offset?: number } = {}, fetchImpl?: FetchFn) =>
  request<Page<IntentionSummary>>(`/api/intentions${qs(q)}`, {}, fetchImpl);

export const fetchIntention = (id: string, fetchImpl?: FetchFn) =>
  request<IntentionDetail>(`/api/intentions/${encodeURIComponent(id)}`, {}, fetchImpl);

export const fetchTasks = (q: { status?: string; intentionId?: string; limit?: number; offset?: number } = {}, fetchImpl?: FetchFn) =>
  request<Page<TaskRow>>(`/api/tasks${qs(q)}`, {}, fetchImpl);

export const fetchRecords = (
  q: { adapter?: string; sourceType?: string; queueStatus?: string; limit?: number; offset?: number } = {},
  fetchImpl?: FetchFn,
) => request<Page<RecordSummary>>(`/api/records${qs(q)}`, {}, fetchImpl);

export const fetchRecord = (id: string, fetchImpl?: FetchFn) =>
  request<StoredRecord>(`/api/records/${encodeURIComponent(id)}`, {}, fetchImpl);

export const ingestRecords = (body: unknown, fetchImpl?: FetchFn) =>
  mutate<IngestionSummary>('/api/records', body, fetchImpl);

export const fetchProposals = (q: { status?: string; limit?: number; offset?: number } = {}, fetchImpl?: FetchFn) =>
  request<Page<ProposalRow>>(`/api/proposals${qs(q)}`, {}, fetchImpl);

export const fetchProposal = (id: string, fetchImpl?: FetchFn) =>
  request<ProposalDetail>(`/api/proposals/${encodeURIComponent(id)}`, {}, fetchImpl);

export const decideProposal = (id: string, decision: 'approve' | 'reject', note?: string, fetchImpl?: FetchFn) =>
  mutate<{ ok: true; status: string; transitionId: string | null; proposal: ProposalRow }>(
    `/api/proposals/${encodeURIComponent(id)}/decision`,
    note ? { decision, note } : { decision },
    fetchImpl,
  );

export const fetchIngestionStatus = (fetchImpl?: FetchFn) =>
  request<IngestionStatus>('/api/ingestion/status', {}, fetchImpl);

export const deliverNextDemoBatch = (fetchImpl?: FetchFn) =>
  request<{ done: false; batch: string; deliveredAt: string; summary: IngestionSummary; progress: IngestionStatus['demo'] }>(
    '/api/demo/next-batch',
    { method: 'POST', body: '{}' },
    fetchImpl,
  );
