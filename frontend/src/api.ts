/**
 * API client for the social-auto-publisher-core REST API.
 * Reads SAP_API_KEY from localStorage (set by the user in Settings).
 * Never sends secrets in URLs; uses Authorization: Bearer header.
 */

const API_BASE = import.meta.env.VITE_API_URL ?? '';

let apiKey = typeof localStorage !== 'undefined' ? localStorage.getItem('sap_api_key') : null;

export function setApiKey(key: string) {
  apiKey = key;
  if (typeof localStorage !== 'undefined') localStorage.setItem('sap_api_key', key);
}

export function getApiKey(): string | null {
  return apiKey;
}

async function request(path: string, opts: RequestInit = {}): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(opts.headers as Record<string, string>) };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetch(`${API_BASE}${path}`, { ...opts, headers });
  if (res.status === 401) throw new Error('Unauthorized — check your API key.');
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`API error ${res.status}: ${body.slice(0, 200)}`);
  }
  return res;
}

export async function getJSON(path: string): Promise<any> {
  const res = await request(path);
  return res.json();
}

export async function postJSON(path: string, body: any): Promise<any> {
  const res = await request(path, { method: 'POST', body: JSON.stringify(body) });
  return res.json();
}

export async function patchJSON(path: string, body: any): Promise<any> {
  const res = await request(path, { method: 'PATCH', body: JSON.stringify(body) });
  return res.json();
}

export async function delJSON(path: string): Promise<any> {
  const res = await request(path, { method: 'DELETE' });
  return res.json();
}

/* Endpoints */
export const api = {
  health: () => getJSON('/api/v1/health'),
  accounts: {
    list: () => getJSON('/api/v1/accounts'),
    connect: (platform: string, state: string) => postJSON('/api/v1/accounts/connect', { platform, state }),
    disconnect: (id: string) => delJSON(`/api/v1/accounts/${id}`),
  },
  posts: {
    list: (params?: { status?: string; limit?: number; offset?: number }) => {
      const qs = params ? '?' + new URLSearchParams(params as Record<string, string>).toString() : '';
      return getJSON(`/api/v1/posts${qs}`);
    },
    create: (body: any) => postJSON('/api/v1/posts', body),
    get: (id: string) => getJSON(`/api/v1/posts/${id}`),
    update: (id: string, body: any) => patchJSON(`/api/v1/posts/${id}`, body),
    remove: (id: string) => delJSON(`/api/v1/posts/${id}`),
    publish: (id: string) => postJSON(`/api/v1/posts/${id}/publish`, {}),
    schedule: (id: string, scheduledAt: string) => postJSON(`/api/v1/posts/${id}/schedule`, { scheduledAt }),
  },
  ai: {
    generate: (body: any) => postJSON('/api/v1/ai/generate', body),
    rewrite: (body: any) => postJSON('/api/v1/ai/rewrite', body),
    adapt: (body: any) => postJSON('/api/v1/ai/adapt', body),
    imagePrompt: (body: any) => postJSON('/api/v1/ai/image-prompt', body),
    providers: () => getJSON('/api/v1/ai/providers'),
  },
  calendar: () => getJSON('/api/v1/calendar'),
  queue: {
    list: () => getJSON('/api/v1/queue'),
    retry: (id: string) => postJSON(`/api/v1/queue/retry/${id}`, {}),
  },
  analytics: (from?: string, to?: string) => {
    const qs = new URLSearchParams();
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    return getJSON(`/api/v1/analytics?${qs.toString()}`);
  },
};
