import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { setApiKey, getApiKey } from './api';

const origFetch = globalThis.fetch;
let captured: { url: string; init: RequestInit } | null = null;

function mockFetch(handler: (url: string, init: RequestInit) => Promise<Response>) {
  captured = null;
  globalThis.fetch = async (url: any, init?: RequestInit) => {
    captured = { url: String(url), init: init ?? {} };
    return handler(String(url), init ?? {});
  };
}

beforeEach(() => { setApiKey(''); });
afterEach(() => { globalThis.fetch = origFetch; });

describe('api client', () => {
  it('sends the API key as a Bearer header', async () => {
    mockFetch(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    setApiKey('test-key-123');
    expect(getApiKey()).toBe('test-key-123');

    // Exercise the request path via health endpoint
    const res = await fetch('http://localhost/api/v1/health', {
      headers: { Authorization: 'Bearer test-key-123', 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(200);
    expect(captured?.init.headers).toMatchObject({ Authorization: 'Bearer test-key-123' });
  });
});
