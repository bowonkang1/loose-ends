export type Route =
  | { name: 'home' }
  | { name: 'intentions'; status?: string }
  | { name: 'intention'; id: string }
  | { name: 'records'; adapter?: string; sourceType?: string; queueStatus?: string }
  | { name: 'record'; id: string }
  | { name: 'tasks'; status?: string }
  | { name: 'agent' }
  | { name: 'run'; id: string }
  | { name: 'proposals'; status?: string }
  | { name: 'proposal'; id: string }
  | { name: 'compose' }
  | { name: 'guide' };

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#/, '');
  const url = new URL(raw || '/', 'http://local');
  const parts = url.pathname.split('/').filter(Boolean);
  const q = url.searchParams;
  const first = parts[0];
  if (!first) return { name: 'home' };
  if (first === 'plans' || first === 'intentions') {
    if (parts[1]) return { name: 'intention', id: parts[1] };
    return { name: 'intentions', status: q.get('status') ?? undefined };
  }
  if (first === 'records' && parts[1]) return { name: 'record', id: parts[1] };
  if (first === 'records') {
    return {
      name: 'records',
      adapter: q.get('adapter') ?? undefined,
      sourceType: q.get('sourceType') ?? undefined,
      queueStatus: q.get('queueStatus') ?? undefined,
    };
  }
  if (first === 'tasks' || first === 'follow-ups') return { name: 'tasks', status: q.get('status') ?? undefined };
  if (first === 'agent' && parts[1] === 'runs' && parts[2]) return { name: 'run', id: parts[2] };
  if (first === 'agent' || first === 'activity') return { name: 'agent' };
  if ((first === 'proposals' || first === 'review') && parts[1]) return { name: 'proposal', id: parts[1] };
  if (first === 'proposals' || first === 'review') return { name: 'proposals', status: q.get('status') ?? undefined };
  if (first === 'compose' || first === 'add' || first === 'inbox') return { name: 'compose' };
  if (first === 'guide' || first === 'example') return { name: 'guide' };
  return { name: 'home' };
}

export function href(route: Route): string {
  switch (route.name) {
    case 'home':
      return '#/';
    case 'intentions':
      return route.status ? `#/plans?status=${encodeURIComponent(route.status)}` : '#/plans';
    case 'intention':
      return `#/plans/${encodeURIComponent(route.id)}`;
    case 'records': {
      const q = new URLSearchParams();
      if (route.adapter) q.set('adapter', route.adapter);
      if (route.sourceType) q.set('sourceType', route.sourceType);
      if (route.queueStatus) q.set('queueStatus', route.queueStatus);
      const s = q.toString();
      return s ? `#/records?${s}` : '#/records';
    }
    case 'record':
      return `#/records/${encodeURIComponent(route.id)}`;
    case 'tasks':
      return route.status ? `#/follow-ups?status=${encodeURIComponent(route.status)}` : '#/follow-ups';
    case 'agent':
      return '#/activity';
    case 'run':
      return `#/agent/runs/${encodeURIComponent(route.id)}`;
    case 'proposals':
      return route.status ? `#/review?status=${encodeURIComponent(route.status)}` : '#/review';
    case 'proposal':
      return `#/review/${encodeURIComponent(route.id)}`;
    case 'compose':
      return '#/add';
    case 'guide':
      return '#/example';
  }
}

export function navigate(route: Route) {
  window.location.hash = href(route).slice(1);
}
