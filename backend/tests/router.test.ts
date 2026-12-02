import { describe, it, expect } from 'vitest';
import { Router, json } from '../src/api/v1/router';
import handler from '../src/index';
import type { Env } from '../src/types';

function makeRouter() {
  const sub = new Router();
  sub.get('/', async () => json({ ok: true }));
  sub.get('/:id', async (_req, ctx) => json({ id: ctx.params.id }));
  sub.post('/:id', async (_req, ctx) => json({ posted: ctx.params.id }));
  const root = new Router();
  root.use('/accounts', sub);
  return root;
}

describe('Router', () => {
  it('matches a mounted root route', async () => {
    const res = await makeRouter().handle(new Request('https://example.com/accounts'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('matches a nested route and extracts params', async () => {
    const res = await makeRouter().handle(new Request('https://example.com/accounts/abc'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 'abc' });
  });

  it('accepts a trailing slash', async () => {
    const res = await makeRouter().handle(new Request('https://example.com/accounts/abc/'));
    expect(await res.json()).toEqual({ id: 'abc' });
  });

  it('respects the HTTP method', async () => {
    const res = await makeRouter().handle(new Request('https://example.com/accounts/abc'));
    expect(await res.json()).toEqual({ id: 'abc' });
    const posted = await makeRouter().handle(new Request('https://example.com/accounts/abc', { method: 'POST' }));
    expect(await posted.json()).toEqual({ posted: 'abc' });
    const missing = await makeRouter().handle(new Request('https://example.com/accounts/abc', { method: 'DELETE' }));
    expect(missing.status).toBe(404);
  });

  it('returns 404 for unknown paths', async () => {
    const res = await makeRouter().handle(new Request('https://example.com/unknown'));
    expect(res.status).toBe(404);
  });

  it('does not match double-slash paths', async () => {
    const res = await makeRouter().handle(new Request('https://example.com//accounts'));
    expect(res.status).toBe(404);
  });
});

describe('Worker API prefix', () => {
  const env = {} as Env;
  const ctx = {} as ExecutionContext;

  it('serves GET /api/v1/health', async () => {
    const res = await handler.fetch(new Request('https://example.com/api/v1/health'), env, ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; service: string };
    expect(body.status).toBe('ok');
    expect(body.service).toBe('social-auto-publisher-core');
  });

  it('serves the /health alias', async () => {
    const res = await handler.fetch(new Request('https://example.com/health'), env, ctx);
    expect(res.status).toBe(200);
  });

  it('returns 404 for an unknown API path', async () => {
    const res = await handler.fetch(new Request('https://example.com/api/v1/nope'), env, ctx);
    expect(res.status).toBe(404);
  });
});
