import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  setApiKey,
  getApiKey,
  clearApiKey,
  setUnauthorizedHandler,
  verifyApiKey,
  api,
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
  setUnauthorizedHandler(null);
});
afterEach(() => {
  globalThis.fetch = origFetch;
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

  it('does not call an authenticated endpoint without a key', async () => {
    mockFetch(async () => jsonResponse({ accounts: [] }));
    await expect(api.accounts.list()).rejects.toThrow('API key is not set');
    expect(captured).toBeNull();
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
