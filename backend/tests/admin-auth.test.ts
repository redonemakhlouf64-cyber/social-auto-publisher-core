/**
 * Owner password authentication: setup, login, session expiry, logout,
 * cookie CSRF enforcement, and login rate limiting.
 */

import { describe, it, expect } from 'vitest';
import handler from '../src/index';
import { Database } from '../src/db';
import { SqliteD1Database } from './mocks/sqliteD1';
import { sha256Hex } from '../src/crypto';
import type { Env } from '../src/types';

const nodeProcess = (globalThis as unknown as {
  process: { cwd(): string; getBuiltinModule(name: string): any };
}).process;
const fs = nodeProcess.getBuiltinModule('node:fs');

const PASSWORD = 'CorrectHorseBattery9!';
const API_KEY = 'test-admin-api-key-12345';
const EMAIL = 'owner@example.test';

function migration(name: string): string {
  return fs.readFileSync(`${nodeProcess.cwd()}/migrations/${name}`, 'utf8');
}

async function makeEnv() {
  const d1 = new SqliteD1Database();
  for (const name of [
    '0001_initial.sql',
    '0002_unified_publishing.sql',
    '0003_rate_limits.sql',
    '0004_admin_auth.sql',
  ]) {
    d1.exec(migration(name));
  }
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

function setCookies(res: Response): string[] {
  const headers = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  const combined = res.headers.get('set-cookie');
  return combined ? [combined] : [];
}

function cookieHeader(res: Response): { cookie: string; csrf: string } {
  const pairs = setCookies(res).map((line) => line.split(';')[0]);
  const csrfPair = pairs.find((pair) => pair.startsWith('sap_csrf='));
  return {
    cookie: pairs.join('; '),
    csrf: csrfPair ? csrfPair.slice('sap_csrf='.length) : '',
  };
}

async function setup(env: Env) {
  const res = await fetchApi(env, '/api/v1/auth/admin/setup', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY}`,
    },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  expect(res.status).toBe(200);
  return cookieHeader(res);
}

async function login(env: Env, password = PASSWORD) {
  return fetchApi(env, '/api/v1/auth/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': crypto.randomUUID() },
    body: JSON.stringify({ email: EMAIL, password }),
  });
}

describe('owner admin authentication', () => {
  it('refuses first-time setup without the API key', async () => {
    const env = await makeEnv();
    const res = await fetchApi(env, '/api/v1/auth/admin/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    expect(res.status).toBe(401);
  });

  it('sets up a password, authenticates the session, and never returns the hash', async () => {
    const env = await makeEnv();
    const cookies = await setup(env);
    expect(cookies.csrf).toBeTruthy();

    const session = await fetchApi(env, '/api/v1/auth/admin/session', {
      headers: { Cookie: cookies.cookie },
    });
    const body = await session.json() as any;
    expect(body.authenticated).toBe(true);
    expect(body.passwordConfigured).toBe(true);
    expect(body.user.email).toBe(EMAIL);
    expect(JSON.stringify(body)).not.toContain('pbkdf2');

    const secondSetup = await fetchApi(env, '/api/v1/auth/admin/setup', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    expect(secondSetup.status).toBe(409);
  });

  it('rejects invalid credentials with a generic error and accepts the correct password', async () => {
    const env = await makeEnv();
    await setup(env);

    const wrong = await login(env, 'DefinitelyWrong9!');
    expect(wrong.status).toBe(401);
    const wrongBody = await wrong.json() as any;
    expect(wrongBody.error.message).toBe('Invalid email or password.');

    const correct = await login(env);
    expect(correct.status).toBe(200);
    const cookies = cookieHeader(correct);
    expect(cookies.csrf).toBeTruthy();
  });

  it('requires CSRF for cookie-authenticated state changes and logout revokes the session', async () => {
    const env = await makeEnv();
    const cookies = await setup(env);

    const noCsrf = await fetchApi(env, '/api/v1/auth/admin/logout', {
      method: 'POST',
      headers: { Cookie: cookies.cookie },
    });
    expect(noCsrf.status).toBe(403);

    const logout = await fetchApi(env, '/api/v1/auth/admin/logout', {
      method: 'POST',
      headers: { Cookie: cookies.cookie, 'X-CSRF-Token': cookies.csrf },
    });
    expect(logout.status).toBe(200);

    const session = await fetchApi(env, '/api/v1/auth/admin/session', {
      headers: { Cookie: cookies.cookie },
    });
    expect((await session.json() as any).authenticated).toBe(false);
  });

  it('rejects expired and idle sessions', async () => {
    const env = await makeEnv();
    await setup(env);
    const db = new Database(env.DB);

    const raw = 'expired-session-token';
    const id = await sha256Hex(raw);
    await db.createAdminSession({
      id,
      userId: 'owner',
      csrfHash: await sha256Hex('expired-csrf'),
      createdAt: new Date(Date.now() - 20 * 60 * 60 * 1000).toISOString(),
      lastSeenAt: new Date(Date.now() - 20 * 60 * 60 * 1000).toISOString(),
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      revokedAt: null,
    });

    const res = await fetchApi(env, '/api/v1/accounts', {
      headers: { Cookie: `sap_session=${raw}; sap_csrf=expired-csrf` },
    });
    expect(res.status).toBe(401);
    expect((await db.getAdminSession(id))?.revokedAt).toBeTruthy();
  });

  it('rate-limits repeated password failures per account', async () => {
    const env = await makeEnv();
    await setup(env);

    let lastStatus = 0;
    for (let i = 0; i < 11; i++) {
      const res = await login(env, `WrongPassword${i}!`);
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);
  }, 30_000);
});
