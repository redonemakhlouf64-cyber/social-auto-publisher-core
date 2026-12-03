/**
 * API client for the social-auto-publisher-core REST API.
 * Reads SAP_API_KEY from localStorage (set by the user in Settings).
 * Never sends secrets in URLs; uses Authorization: Bearer header.
 */

const API_BASE = import.meta.env.VITE_API_URL ?? '';
const STORAGE_KEY = 'sap_api_key';

function normalizeKey(key: string): string {
  // Copying a key from a terminal or password manager often includes a
  // trailing newline/space. D1 auth hashes the exact bytes, so trim here.
  return key.trim();
}

let apiKey: string | null = typeof localStorage !== 'undefined'
  ? normalizeKey(localStorage.getItem(STORAGE_KEY) ?? '') || null
  : null;

let unauthorizedHandler: (() => void) | null = null;
let sessionAuthPreferred = false;

/** Prefer the HttpOnly session cookie even if an older API key is stored. */
export function setSessionAuthPreferred(value: boolean) {
  sessionAuthPreferred = value;
}

function cookieValue(name: string): string | null {
  if (typeof document === 'undefined') return null;
  for (const part of document.cookie.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || null;
  }
  return null;
}

/** CSRF token for cookie-authenticated unsafe requests (double-submit). */
function csrfHeader(): Record<string, string> {
  const token = cookieValue('sap_csrf');
  return token ? { 'X-CSRF-Token': token } : {};
}

function authHeaders(method: string): Record<string, string> {
  const headers: Record<string, string> = {};
  if (apiKey && !sessionAuthPreferred) headers.Authorization = `Bearer ${apiKey}`;
  const m = method.toUpperCase();
  if (m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS') Object.assign(headers, csrfHeader());
  return headers;
}

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

export function setApiKey(key: string) {
  const normalized = normalizeKey(key);
  apiKey = normalized || null;
  if (typeof localStorage !== 'undefined') {
    if (normalized) localStorage.setItem(STORAGE_KEY, normalized);
    else localStorage.removeItem(STORAGE_KEY);
  }
}

export function clearApiKey() {
  setApiKey('');
}

export function getApiKey(): string | null {
  return apiKey;
}

/**
 * Validate a key before saving it. Uses an authenticated, read-only endpoint
 * and deliberately does not trigger the global unauthorized handler so the
 * setup screen can show the error in place.
 */
export async function verifyApiKey(key: string): Promise<void> {
  const cleaned = normalizeKey(key);
  if (!cleaned) throw new Error('Enter the Worker SAP_API_KEY.');
  const res = await fetch(`${API_BASE}/api/v1/accounts`, {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cleaned}`,
    },
  });
  if (res.status === 401) {
    throw new Error('Unauthorized — the API key was rejected. Check the Worker SAP_API_KEY.');
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`API error ${res.status}: ${body.slice(0, 200)}`);
  }
}

async function uploadFile(path: string, file: File): Promise<any> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: authHeaders('POST'),
    credentials: 'same-origin',
    body: form,
  });
  if (res.status === 401) {
    unauthorizedHandler?.();
    throw new Error('Unauthorized — sign in again or re-enter the API key.');
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Upload failed (${res.status}): ${body.slice(0, 200)}`);
  }
  return res.json();
}

async function request(path: string, opts: RequestInit = {}): Promise<Response> {
  const method = (opts.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...authHeaders(method),
    ...(opts.headers as Record<string, string>),
  };
  const res = await fetch(`${API_BASE}${path}`, { ...opts, headers, credentials: 'same-origin' });
  if (res.status === 401) {
    unauthorizedHandler?.();
    throw new Error('Unauthorized — sign in again or re-enter the Worker SAP_API_KEY.');
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`API error ${res.status}: ${body.slice(0, 200)}`);
  }
  return res;
}

async function adminRequest(path: string, opts: RequestInit = {}, bearer?: string): Promise<any> {
  const method = (opts.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(method !== 'GET' && method !== 'HEAD' ? csrfHeader() : {}),
    ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
    ...(opts.headers as Record<string, string>),
  };
  const res = await fetch(`${API_BASE}${path}`, { ...opts, headers, credentials: 'same-origin' });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    let message = `API error ${res.status}: ${body.slice(0, 200)}`;
    try {
      const parsed = JSON.parse(body) as { error?: { message?: string } };
      if (parsed.error?.message) message = parsed.error.message;
    } catch {
      // Keep the bounded fallback text.
    }
    throw new Error(message);
  }
  return res.json();
}

export type AdminSessionStatus = {
  authenticated: boolean;
  passwordConfigured: boolean;
  user?: { id: string; email: string | null };
};

export const adminAuth = {
  session: () => adminRequest('/api/v1/auth/admin/session'),
  login: (email: string, password: string) =>
    adminRequest('/api/v1/auth/admin/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  setup: (email: string, password: string, apiKeyValue: string) =>
    adminRequest(
      '/api/v1/auth/admin/setup',
      { method: 'POST', body: JSON.stringify({ email, password }) },
      normalizeKey(apiKeyValue),
    ),
  logout: () => adminRequest('/api/v1/auth/admin/logout', { method: 'POST' }),
  resetWithApiKey: (password: string, apiKeyValue: string) =>
    adminRequest(
      '/api/v1/auth/admin/reset',
      { method: 'POST', body: JSON.stringify({ password }) },
      normalizeKey(apiKeyValue),
    ),
  changePassword: (currentPassword: string, newPassword: string) =>
    adminRequest('/api/v1/auth/admin/password', {
      method: 'PATCH',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
};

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
    get: (id: string) => getJSON(`/api/v1/accounts/${id}`),
    connect: (platform: string, state: string) => postJSON('/api/v1/accounts/connect', { platform, state }),
    disconnect: (id: string) => delJSON(`/api/v1/accounts/${id}`),
    boards: (id: string) => getJSON(`/api/v1/accounts/${id}/boards`),
    setBoard: (id: string, selectedBoardId: string) => patchJSON(`/api/v1/accounts/${id}`, { selectedBoardId }),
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
    cancel: (id: string) => postJSON(`/api/v1/posts/${id}/cancel`, {}),
    deliveries: (id: string) => getJSON(`/api/v1/posts/${id}/deliveries`),
    recentDeliveries: (limit = 50) => getJSON(`/api/v1/posts/deliveries/recent?limit=${limit}`),
    retryDelivery: (id: string, targetId: string, confirmUncertain = false) =>
      postJSON(`/api/v1/posts/${id}/deliveries/${targetId}/retry`, { confirmUncertain }),
  },
  publish: {
    create: (body: any) => postJSON('/api/v1/publish', body),
    get: (jobId: string) => getJSON(`/api/v1/publish/${jobId}`),
  },
  media: {
    list: () => getJSON('/api/v1/media'),
    upload: (file: File) => uploadFile('/api/v1/media', file),
    remove: (id: string) => delJSON(`/api/v1/media/${id}`),
  },
  integrations: {
    list: () => getJSON('/api/v1/integrations'),
    get: (platform: string) => getJSON(`/api/v1/integrations/${platform}`),
    connect: (platform: string) => postJSON(`/api/v1/integrations/${platform}/connect`, {}),
    disconnect: (platform: string, accountId: string) => postJSON(`/api/v1/integrations/${platform}/disconnect`, { accountId }),
  },
  browser: {
    status: () => getJSON('/api/v1/browser/status'),
    profiles: () => getJSON('/api/v1/browser/profiles'),
    createProfile: (body: any) => postJSON('/api/v1/browser/profiles', body),
    action: (id: string, action: 'start' | 'stop' | 'reauth') => postJSON(`/api/v1/browser/profiles/${id}/${action}`, {}),
    removeProfile: (id: string) => delJSON(`/api/v1/browser/profiles/${id}`),
    jobs: () => getJSON('/api/v1/browser/jobs'),
    createJob: (body: any) => postJSON('/api/v1/browser/jobs', body),
    job: (id: string) => getJSON(`/api/v1/browser/jobs/${id}`),
    cancelJob: (id: string) => postJSON(`/api/v1/browser/jobs/${id}/cancel`, {}),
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
    retry: (id: string, confirmUncertain = false) => postJSON(`/api/v1/queue/retry/${id}`, { confirmUncertain }),
  },
  analytics: (from?: string, to?: string) => {
    const qs = new URLSearchParams();
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    return getJSON(`/api/v1/analytics?${qs.toString()}`);
  },
};
