import { useEffect, useState } from 'react';
import { fetchIntention, type IntentionDetail } from '../api.ts';

export function useIntentionDetails(ids: string[], cap = 12): Map<string, IntentionDetail> {
  const [map, setMap] = useState<Map<string, IntentionDetail>>(new Map());
  const key = ids.slice(0, cap).join(',');
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    Promise.all(
      key.split(',').map(async (id) => {
        try {
          return [id, await fetchIntention(id)] as const;
        } catch {
          return null;
        }
      }),
    ).then((rows) => {
      if (cancelled) return;
      const next = new Map<string, IntentionDetail>();
      for (const row of rows) if (row) next.set(row[0], row[1]);
      setMap(next);
    });
    return () => {
      cancelled = true;
    };
  }, [key]);
  return map;
}
