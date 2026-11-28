export interface HealthResponse {
  status: 'ok' | 'degraded';
  service: string;
  timestamp: string;
  uptimeSeconds: number;
  database: { ok: boolean; schemaVersion: number | null; expectedSchemaVersion: number };
}

/** Fetch backend health. A 503 still carries a valid (degraded) body. */
export async function fetchHealth(fetchImpl: typeof fetch = fetch): Promise<HealthResponse> {
  const res = await fetchImpl('/api/health', { headers: { Accept: 'application/json' } });
  if (!res.ok && res.status !== 503) throw new Error(`Health check failed: HTTP ${res.status}`);
  return (await res.json()) as HealthResponse;
}
