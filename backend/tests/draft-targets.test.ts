/**
 * Platform-independent drafts are allowed; scheduling/publishing them without
 * a destination is rejected with an actionable validation error.
 */

import { describe, it, expect } from 'vitest';
import handler from '../src/index';
import type { Env } from '../src/types';

const nodeProcess = (globalThis as unknown as {
  process: { cwd(): string; getBuiltinModule(name: string): any };
}).process;
const fs = nodeProcess.getBuiltinModule('node:fs');
const { DatabaseSync } = nodeProcess.getBuiltinModule('node:sqlite');

const API_KEY = 'test-draft-api-key-12345';

function migration(name: string): string {
  return fs.readFileSync(`${nodeProcess.cwd()}/migrations/${name}`, 'utf8');
}

function makeEnv() {
  const sqlite = new DatabaseSync(':memory:');
  for (const name of [
    '0001_initial.sql',
    '0002_unified_publishing.sql',
    '0003_rate_limits.sql',
    '0004_admin_auth.sql',
  ]) {
    sqlite.exec(migration(name));
  }
  const d1 = {
    prepare(sql: string) {
      let params: unknown[] = [];
      return {
        bind(...values: unknown[]) {
          params = values;
          return this;
        },
        async run() {
          const statement = sqlite.prepare(sql);
          if (/^\s*(SELECT|WITH)\b/i.test(sql) || /\bRETURNING\b/i.test(sql)) {
            return { success: true, results: statement.all(...params), meta: { changes: 0 } };
          }
          const result = statement.run(...params);
          return { success: true, results: [], meta: { changes: Number(result.changes ?? 0) } };
        },
      };
    },
    async batch(statements: any[]) {
      const out = [];
      for (const statement of statements) out.push(await statement.run());
      return out;
    },
  };
  return {
    DB: d1,
    MEDIA: {},
    PUBLISH_QUEUE: { send: async () => undefined },
    APP_URL: 'https://example.com',
    ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    SAP_API_KEY: API_KEY,
  } as unknown as Env;
}

function fetchApi(env: Env, path: string, init: RequestInit = {}) {
  return handler.fetch(new Request(`https://example.com${path}`, init), env, {} as ExecutionContext);
}

const authHeaders = {
  'Content-Type': 'application/json',
  Authorization: `Bearer ${API_KEY}`,
};

describe('platform-independent drafts', () => {
  it('creates and edits a draft without any connected account', async () => {
    const env = makeEnv();
    const created = await fetchApi(env, '/api/v1/posts', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ body: 'A text-only draft', status: 'draft' }),
    });
    expect(created.status).toBe(201);
    const body = await created.json() as any;
    expect(body.post.status).toBe('draft');
    expect(body.targets).toEqual([]);
    expect(body.jobIds).toEqual([]);

    const patched = await fetchApi(env, `/api/v1/posts/${body.post.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ body: 'An edited text-only draft' }),
    });
    expect(patched.status).toBe(200);
  });

  it('refuses to schedule or publish a draft with no target', async () => {
    const env = makeEnv();
    const created = await fetchApi(env, '/api/v1/posts', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ body: 'No destination yet', status: 'draft' }),
    });
    const { post } = await created.json() as any;

    const scheduledAt = new Date(Date.now() + 60 * 60_000).toISOString();
    const schedule = await fetchApi(env, `/api/v1/posts/${post.id}/schedule`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ scheduledAt }),
    });
    expect(schedule.status).toBe(400);
    expect((await schedule.json() as any).error.code).toBe('MISSING_TARGETS');

    const publish = await fetchApi(env, `/api/v1/posts/${post.id}/publish`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    expect(publish.status).toBe(400);
    expect((await publish.json() as any).error.code).toBe('MISSING_TARGETS');
  });

  it('still requires an account when a platform is explicitly selected', async () => {
    const env = makeEnv();
    const res = await fetchApi(env, '/api/v1/posts', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ body: 'X draft', status: 'draft', platforms: ['x'] }),
    });
    expect(res.status).toBe(400);
    expect((await res.json() as any).error.code).toBe('ACCOUNT_NOT_CONNECTED');
  });
});
