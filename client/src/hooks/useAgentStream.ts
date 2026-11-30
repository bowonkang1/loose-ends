import { useEffect, useRef, useState } from 'react';
import { AGENT_EVENT_TYPES, type AgentEvent } from '../api.ts';

export function useAgentStream(enabled: boolean, limit = 80): {
  events: AgentEvent[];
  connected: boolean;
  error: string | null;
} {
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seen = useRef(new Set<number>());

  useEffect(() => {
    if (!enabled) {
      setConnected(false);
      return;
    }
    seen.current = new Set();
    const es = new EventSource('/api/agent/stream');
    const push = (raw: MessageEvent) => {
      try {
        const event = JSON.parse(String(raw.data)) as AgentEvent;
        const seq = event.seq;
        if (typeof seq === 'number') {
          if (seen.current.has(seq)) return;
          seen.current.add(seq);
        }
        setEvents((prev) => {
          const next = [...prev, event];
          return next.length > limit ? next.slice(-limit) : next;
        });
      } catch {
        /* ignore malformed frames */
      }
    };
    for (const type of AGENT_EVENT_TYPES) es.addEventListener(type, push);
    es.onopen = () => {
      setConnected(true);
      setError(null);
    };
    es.onerror = () => {
      setConnected(false);
      setError('Live stream disconnected. The browser will retry.');
    };
    return () => {
      es.close();
      setConnected(false);
    };
  }, [enabled, limit]);

  return { events, connected, error };
}
