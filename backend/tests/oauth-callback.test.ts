/**
 * OAuth callback tests: state validation and safe error redirects.
 */

import { describe, it, expect, afterEach } from 'vitest';
import handler from '../src/index';
import { Database } from '../src/db';
import { SqliteD1Database } from './mocks/sqliteD1';
import type { Env } from '../src/types';

const nodeProcess = (globalThis as unknown as {
  process: { cwd(): string; getBuiltinModule(name: string): any };
}).process;
const fs = nodeProcess.getBuiltinModule('node:fs');
const origFetch = globalThis.fetch;

function migration(name: string): string {
  return fs.readFileSync(`${nodeProcess.cwd()}/migrations/${name}`, 'utf8');
}

async function makeEnv() {
  const d1 = new SqliteD1Database();
  d1.exec(migration('0001_initial.sql'));
  d1.exec(migration('0002_unified_publishing.sql'));
  d1.exec(migration('0003_rate_limits.sql'));
  d1.exec(migration('0004_admin_auth.sql'));
  const db = new Database(d1 as any);
  await db.setSetting('oauth_state:safe-state', JSON.stringify({
    platform: 'facebook',
    createdAt: Date.now(),
  }));
  return {
    DB: d1,
    MEDIA: {},
    PUBLISH_QUEUE: { send: async () => undefined },
    APP_URL: 'https://example.com',
    ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    FACEBOOK_APP_ID: 'app-id',
    FACEBOOK_APP_SECRET: 'app-secret',
  } as unknown as Env;
}

afterEach(() => { globalThis.fetch = origFetch; });

describe('OAuth callback error redirects', () => {
  it('does not echo upstream error bodies or credentials into the redirect URL', async () => {
    globalThis.fetch = async () => new Response(
      JSON.stringify({ error: 'bad_verification_code', access_token: 'super-secret-token-value' }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    );

    const env = await makeEnv();
    const res = await handler.fetch(
      new Request('https://example.com/api/v1/auth/facebook/callback?code=bad-code&state=safe-state'),
      env,
      {} as ExecutionContext,
    );

    expect(res.status).toBe(302);
    const location = res.headers.get('location') || '';
    expect(location).toContain('error=oauth_failed');
    expect(location).toContain('reason=oauth_failed');
    expect(location).not.toContain('super-secret-token-value');
    expect(location).not.toContain('bad-code');
  });

  it('reports only a bounded validation reason for an invalid state', async () => {
    const env = await makeEnv();
    const res = await handler.fetch(
      new Request('https://example.com/api/v1/auth/facebook/callback?code=bad-code&state=unknown-state'),
      env,
      {} as ExecutionContext,
    );

    expect(res.status).toBe(302);
    const location = res.headers.get('location') || '';
    expect(location).toContain('reason=INVALID_OAUTH_STATE');
    expect(location).not.toContain('unknown-state');
    expect(location).not.toContain('bad-code');
  });
});
