/**
 * Regression tests for manual delivery/queue retry guards.
 *
 * A retry must never revive a cancelled post or race an in-flight delivery.
 */

import { describe, it, expect } from 'vitest';
import handler from '../src/index';
import { Database } from '../src/db';
import { SqliteD1Database } from './mocks/sqliteD1';
import type { Env } from '../src/types';

const nodeProcess = (globalThis as unknown as {
  process: { cwd(): string; getBuiltinModule(name: string): any };
}).process;
const fs = nodeProcess.getBuiltinModule('node:fs');

const API_KEY = 'test-api-key-retry-guards';
const NOW = new Date().toISOString();

function migration(name: string): string {
  return fs.readFileSync(`${nodeProcess.cwd()}/migrations/${name}`, 'utf8');
}

type SeedStatus = {
  postStatus: string;
  targetStatus: string;
  jobStatus: string;
};

async function makeEnv(status: SeedStatus) {
  const d1 = new SqliteD1Database();
  d1.exec(migration('0001_initial.sql'));
  d1.exec(migration('0002_unified_publishing.sql'));
  d1.exec(migration('0003_rate_limits.sql'));
  d1.exec(migration('0004_admin_auth.sql'));
  const db = new Database(d1 as any);

  await db.query(
    `INSERT INTO posts (id, user_id, title, body, status, idempotency_key, ai_generated, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?7)`,
    ['post-1', 'owner', 'Retry guard test', 'Hello', status.postStatus, 'post-key-retry-guard', NOW],
  );
  await db.query(
    `INSERT INTO social_accounts (id, user_id, platform, platform_account_id, platform_account_name,
       access_token_encrypted, is_active, connected_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7)`,
    ['acc-1', 'owner', 'x', 'x-remote', 'X test', 'encrypted', NOW],
  );
  await db.query(
    `INSERT INTO post_platform_targets (id, post_id, account_id, platform, status, retry_count,
       max_retries, idempotency_key, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, 0, 5, ?6, ?7, ?7)`,
    ['target-1', 'post-1', 'acc-1', 'x', status.targetStatus, 'post-1:x:acc-1', NOW],
  );
  await db.query(
    `INSERT INTO publish_jobs (id, post_id, account_id, platform, status, attempt, max_attempts,
       next_run_at, idempotency_key, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, 1, 5, ?6, ?7, ?8, ?8)`,
    ['job-1', 'post-1', 'acc-1', 'x', status.jobStatus, NOW, 'post-1:target:target-1', NOW],
  );

  const sent: unknown[] = [];
  const env = {
    DB: d1,
    MEDIA: {},
    PUBLISH_QUEUE: { send: async (message: unknown) => { sent.push(message); } },
    SAP_API_KEY: API_KEY,
    ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  } as unknown as Env;

  return { env, db, sent };
}

function request(path: string): Request {
  return new Request(`https://example.com${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: '{}',
  });
}

describe('manual delivery retry guards', () => {
  it('refuses to retry a delivery belonging to a cancelled post', async () => {
    const { env, db, sent } = await makeEnv({ postStatus: 'cancelled', targetStatus: 'cancelled', jobStatus: 'dlq' });
    const res = await handler.fetch(
      request('/api/v1/posts/post-1/deliveries/target-1/retry'),
      env,
      {} as ExecutionContext,
    );
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe('POST_CANCELLED');
    expect(sent).toHaveLength(0);
    expect((await db.getPost('post-1'))?.status).toBe('cancelled');
    expect((await db.getTarget('target-1'))?.status).toBe('cancelled');
  });

  it('refuses to retry a delivery while a publish attempt is active', async () => {
    const { env, db, sent } = await makeEnv({ postStatus: 'publishing', targetStatus: 'publishing', jobStatus: 'failed' });
    const res = await handler.fetch(
      request('/api/v1/posts/post-1/deliveries/target-1/retry'),
      env,
      {} as ExecutionContext,
    );
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe('ACTIVE_DELIVERY');
    expect(sent).toHaveLength(0);
    expect((await db.getPost('post-1'))?.status).toBe('publishing');
    expect((await db.getTarget('target-1'))?.status).toBe('publishing');
  });

  it('refuses to retry a queue job belonging to a cancelled post', async () => {
    const { env, db, sent } = await makeEnv({ postStatus: 'cancelled', targetStatus: 'cancelled', jobStatus: 'dlq' });
    const res = await handler.fetch(
      request('/api/v1/queue/retry/job-1'),
      env,
      {} as ExecutionContext,
    );
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe('POST_CANCELLED');
    expect(sent).toHaveLength(0);
    expect((await db.getPost('post-1'))?.status).toBe('cancelled');
    expect((await db.getJob('job-1'))?.status).toBe('dlq');
  });
});
