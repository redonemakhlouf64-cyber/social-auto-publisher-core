import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  setApiKey,
  getApiKey,
  clearApiKey,
  setUnauthorizedHandler,
  verifyApiKey,
  adminAuth,
  api,
  setSessionAuthPreferred,
} from './api';

const origFetch = globalThis.fetch;
let captured: { url: string; init: RequestInit } | null = null;

function mockFetch(handler: (url: string, init: RequestInit) => Promise<Response>) {
  captured = null;
  globalThis.fetch = async (url: any, init?: RequestInit) => {
    captured = { url: String(url), init: init ?? {} };
    return handler(String(url), init ?? {});
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  setApiKey('');
  setSessionAuthPreferred(false);
  setUnauthorizedHandler(null);
});
afterEach(() => {
  globalThis.fetch = origFetch;
  setSessionAuthPreferred(false);
  setUnauthorizedHandler(null);
});

describe('api key handling', () => {
  it('trims surrounding whitespace before storing and sending the key', async () => {
    mockFetch(async () => jsonResponse({ accounts: [] }));
    setApiKey('  test-key-123\n');
    expect(getApiKey()).toBe('test-key-123');

    await api.accounts.list();
    expect((captured?.init.headers as Record<string, string>).Authorization).toBe('Bearer test-key-123');
  });

  it('clears the stored key', () => {
    setApiKey('test-key-123');
    clearApiKey();
    expect(getApiKey()).toBeNull();
  });

  it('prefers the session cookie over a stored fallback key', async () => {
    mockFetch(async () => jsonResponse({ accounts: [] }));
    setApiKey('stale-key');
    setSessionAuthPreferred(true);
    await api.accounts.list();
    expect((captured?.init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('allows a cookie session when no API key is stored', async () => {
    mockFetch(async () => jsonResponse({ accounts: [] }));
    await api.accounts.list();
    expect(captured?.url).toContain('/api/v1/accounts');
    expect(captured?.init.credentials).toBe('same-origin');
    expect((captured?.init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('uses the admin login endpoint without triggering the key gate', async () => {
    mockFetch(async () => jsonResponse({ ok: true, user: { id: 'owner', email: 'owner@example.com' } }));
    const result = await adminAuth.login('owner@example.com', 'CorrectHorseBattery9!');
    expect(result.ok).toBe(true);
    expect(captured?.url).toContain('/api/v1/auth/admin/login');
    expect(captured?.init.credentials).toBe('same-origin');
  });

  it('verifies a key against an authenticated endpoint', async () => {
    mockFetch(async () => jsonResponse({ accounts: [] }));
    await verifyApiKey('  good-key  ');
    expect(captured?.url).toContain('/api/v1/accounts');
    expect((captured?.init.headers as Record<string, string>).Authorization).toBe('Bearer good-key');
  });

  it('rejects an invalid key and invokes the unauthorized handler on normal calls', async () => {
    let unauthorized = false;
    setUnauthorizedHandler(() => {
      unauthorized = true;
    });
    setApiKey('bad-key');
    mockFetch(async () => jsonResponse({ error: 'Unauthorized' }, 401));

    await expect(api.accounts.list()).rejects.toThrow('Unauthorized');
    expect(unauthorized).toBe(true);
  });

  it('does not invoke the global unauthorized handler during explicit verification', async () => {
    let unauthorized = false;
    setUnauthorizedHandler(() => {
      unauthorized = true;
    });
    mockFetch(async () => jsonResponse({ error: 'Unauthorized' }, 401));

    await expect(verifyApiKey('bad-key')).rejects.toThrow('Unauthorized');
    expect(unauthorized).toBe(false);
  });
});
