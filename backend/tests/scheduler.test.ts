/**
 * Scheduler tests: duplicate prevention, job locking, retry/backoff, DLQ.
 * Uses the fake D1 database and a fake adapter registry.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FakeD1Database } from './mocks/d1';
import { Database } from '../src/db';
import { Scheduler, DueJobWithContext } from '../src/services/scheduler';
import { AdapterRegistry } from '../src/adapters/registry';
import { AdapterError, RateLimitError } from '../src/adapters/base';
import { SocialAccount, Post, PostPlatformTarget, Platform } from '../src/types';

function makeDb(): Database {
  const fake = new FakeD1Database();
  return new Database(fake as any);
}

function makeAccount(platform: Platform, id = 'acc-1'): SocialAccount {
  return {
    id,
    userId: 'owner',
    platform,
    platformAccountId: 'platform-1',
    platformAccountName: 'Test Account',
    accessTokenEncrypted: 'encrypted',
    accessTokenExpiresAt: null,
    refreshTokenEncrypted: null,
    scope: null,
    metadata: null,
    isActive: true,
    connectedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function makePost(id = 'post-1'): Post {
  return {
    id,
    userId: 'owner',
    title: null,
    body: 'Hello world',
    status: 'scheduled',
    scheduledAt: new Date().toISOString(),
    publishedAt: null,
    timezone: 'UTC',
    language: 'en',
    brandVoice: null,
    mediaIds: [],
    aiGenerated: false,
    aiPrompt: null,
    idempotencyKey: 'key-' + id,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function makeTarget(postId: string, platform: Platform, accountId = 'acc-1', published = false): PostPlatformTarget {
  return {
    id: `target-${postId}-${platform}`,
    postId,
    accountId,
    platform,
    status: published ? 'published' : 'scheduled',
    platformPostId: published ? 'platform-post-123' : null,
    platformUrl: null,
    errorCode: null,
    errorMessage: null,
    scheduledAt: new Date().toISOString(),
    publishedAt: published ? new Date().toISOString() : null,
    retryCount: 0,
    maxRetries: 5,
    lastAttemptAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

class FakeAdapter {
  publishCalls: any[] = [];
  shouldFail = false;
  failOnce = false;
  async publish(input: any) {
    this.publishCalls.push(input);
    if (this.shouldFail) {
      throw new RateLimitError('x', 'boom', 1);
    }
    if (this.failOnce) {
      this.failOnce = false;
      throw new RateLimitError('x', 'temporary', 1);
    }
    return { platform: input.target.platform, status: 'success', platformPostId: 'pp-' + Math.floor(Math.random() * 100000), platformUrl: 'https://example.com/post', publishedAt: new Date().toISOString() };
  }
}

function makeScheduler(db: Database, adapters: Map<Platform, FakeAdapter>) {
  const registry = new AdapterRegistry({} as any);
  // Inject fake adapters by monkey-patching the internal map.
  (registry as any).adapters = adapters;
  (registry as any).has = (p: Platform) => adapters.has(p);
  (registry as any).get = (p: Platform) => {
    const a = adapters.get(p);
    if (!a) throw new Error('No adapter for ' + p);
    return a;
  };
  return new Scheduler(db, registry);
}

describe('scheduler', () => {
  let db: Database;
  let adapters: Map<Platform, FakeAdapter>;
  let sched: Scheduler;

  beforeEach(async () => {
    db = makeDb();
    adapters = new Map();
    for (const p of ['x', 'facebook', 'pinterest'] as Platform[]) {
      adapters.set(p, new FakeAdapter());
    }
    sched = makeScheduler(db, adapters);

    // Seed tables via direct SQL through Database helpers isn't possible without
    // running migrations, so we use the fake DB seed directly.
    const fake = (db as any).db as FakeD1Database;
    fake.seed('posts', [makePost()]);
    fake.seed('social_accounts', [makeAccount('x'), makeAccount('facebook', 'acc-2'), makeAccount('pinterest', 'acc-3')]);
    fake.seed('post_platform_targets', [
      makeTarget('post-1', 'x'),
      makeTarget('post-1', 'facebook', 'acc-2'),
      makeTarget('post-1', 'pinterest', 'acc-3'),
    ]);
    fake.seed('publish_jobs', []);
  });

  it('creates jobs for all targets of a scheduled post', async () => {
    const ids = await sched.createJobsForPost('post-1');
    expect(ids.length).toBe(3);
  });

  it('does not create duplicate jobs for already-published targets', async () => {
    const fake = (db as any).db as FakeD1Database;
    fake.seed('post_platform_targets', [
      makeTarget('post-1', 'x', 'acc-1', true), // already published
      makeTarget('post-1', 'facebook', 'acc-2'),
    ]);
    fake.seed('publish_jobs', []);
    const ids = await sched.createJobsForPost('post-1');
    expect(ids.length).toBe(1); // only the non-published target
  });

  it('publishes a job and marks it completed', async () => {
    const fake = (db as any).db as FakeD1Database;
    fake.seed('publish_jobs', []);
    const ids = await sched.createJobsForPost('post-1');
    const job = await db.getJob(ids[0]);
    const enriched: DueJobWithContext = {
      ...job!,
      post: makePost(),
      account: makeAccount('x'),
      target: makeTarget('post-1', 'x'),
    };
    const result = await sched.processJob(enriched, 'worker-1', []);
    expect(result.processed).toBe(true);
    expect(result.skipped).toBe(false);
    const updated = await db.getJob(ids[0]);
    expect(updated?.status).toBe('completed');
    const adapter = adapters.get('x')!;
    expect(adapter.publishCalls.length).toBe(1);
  });

  it('skips already-published targets (duplicate prevention)', async () => {
    const fake = (db as any).db as FakeD1Database;
    fake.seed('publish_jobs', []);
    const ids = await sched.createJobsForPost('post-1');
    const job = await db.getJob(ids[0]);
    const enriched: DueJobWithContext = {
      ...job!,
      post: makePost(),
      account: makeAccount('x'),
      target: makeTarget('post-1', 'x', 'acc-1', true), // already published
    };
    const result = await sched.processJob(enriched, 'worker-1', []);
    expect(result.skipped).toBe(true);
    expect(adapters.get('x')!.publishCalls.length).toBe(0);
  });

  it('locks a job so a second worker skips it', async () => {
    const fake = (db as any).db as FakeD1Database;
    fake.seed('publish_jobs', []);
    const ids = await sched.createJobsForPost('post-1');
    const job = await db.getJob(ids[0]);
    const enriched: DueJobWithContext = {
      ...job!,
      post: makePost(),
      account: makeAccount('x'),
      target: makeTarget('post-1', 'x'),
    };
    const r1 = await sched.processJob(enriched, 'worker-1', []);
    expect(r1.processed).toBe(true);
    // Job now completed; re-processing should skip as duplicate.
    const r2 = await sched.processJob(enriched, 'worker-2', []);
    expect(r2.skipped).toBe(true);
  });

  it('retries with backoff and moves to DLQ after max attempts', async () => {
    const failing = new FakeAdapter();
    failing.shouldFail = true;
    adapters.set('x', failing);
    sched = makeScheduler(db, adapters);

    const fake = (db as any).db as FakeD1Database;
    fake.seed('publish_jobs', []);
    const ids = await sched.createJobsForPost('post-1');
    const job = await db.getJob(ids[0]);
    const enriched: DueJobWithContext = {
      ...job!,
      post: makePost(),
      account: makeAccount('x'),
      target: makeTarget('post-1', 'x'),
    };

    for (let i = 0; i < 6; i++) {
      await sched.processJob(enriched, 'worker-1', []);
      const updated = await db.getJob(ids[0]);
      if (!updated) break;
      enriched.attempt = updated.attempt;
      enriched.target = (await db.getTarget('target-post-1-x'))!;
      if (updated.status === 'dlq') break;
    }
    const final = await db.getJob(ids[0]);
    expect(final?.status).toBe('dlq');
    expect(failing.publishCalls.length).toBe(5); // max attempts
  });

  it('marks a successful platform call as uncertain when the result cannot be persisted', async () => {
    const fake = (db as any).db as FakeD1Database;
    fake.seed('publish_jobs', []);
    const ids = await sched.createJobsForPost('post-1');
    const job = await db.getJob(ids[0]);
    const enriched: DueJobWithContext = {
      ...job!,
      post: makePost(),
      account: makeAccount('x'),
      target: makeTarget('post-1', 'x'),
    };
    const originalUpdate = db.updateTarget.bind(db);
    let failed = false;
    vi.spyOn(db, 'updateTarget').mockImplementation(async (id, updates) => {
      if (updates.status === 'published' && !failed) {
        failed = true;
        throw new Error('D1 write failed after platform accepted the post');
      }
      return originalUpdate(id, updates);
    });

    const result = await sched.processJob(enriched, 'worker-1', []);
    expect(result.processed).toBe(true);
    expect(adapters.get('x')!.publishCalls.length).toBe(1);
    expect((await db.getJob(ids[0]))?.status).toBe('dlq');
    const target = await db.getTarget('target-post-1-x');
    expect(target?.uncertainAt).toBeTruthy();
    expect(target?.errorCode).toBe('UNCERTAIN');
  });

  it('recovers an interrupted started attempt as uncertain without republishing', async () => {
    const fake = (db as any).db as FakeD1Database;
    fake.seed('post_platform_targets', [{ ...makeTarget('post-1', 'x'), status: 'publishing' }]);
    fake.seed('publish_jobs', [{
      id: 'job-crashed',
      postId: 'post-1',
      accountId: 'acc-1',
      platform: 'x',
      status: 'processing',
      attempt: 1,
      maxAttempts: 5,
      nextRunAt: new Date(Date.now() - 60_000).toISOString(),
      lockedBy: 'dead-worker',
      lockedAt: new Date(Date.now() - 11 * 60_000).toISOString(),
      idempotencyKey: 'post-1:target:target-post-1-x',
      lastError: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }]);
    fake.seed('delivery_attempts', [{
      id: 'attempt-1',
      targetId: 'target-post-1-x',
      jobId: 'job-crashed',
      postId: 'post-1',
      platform: 'x',
      attempt: 1,
      status: 'started',
      startedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    }]);
    const job = await db.getJob('job-crashed');
    const enriched: DueJobWithContext = {
      ...job!,
      post: makePost(),
      account: makeAccount('x'),
      target: (await db.getTarget('target-post-1-x'))!,
    };

    const result = await sched.processJob(enriched, 'worker-2', []);
    expect(result.processed).toBe(true);
    expect(adapters.get('x')!.publishCalls.length).toBe(0);
    expect((await db.getJob('job-crashed'))?.status).toBe('dlq');
    expect((await db.getTarget('target-post-1-x'))?.uncertainAt).toBeTruthy();
  });

  it('recovers an explicit DLQ job while preserving its identity and idempotency key', async () => {
    const fake = (db as any).db as FakeD1Database;
    fake.seed('post_platform_targets', [{ ...makeTarget('post-1', 'x'), status: 'failed' }]);
    fake.seed('publish_jobs', [{
      id: 'job-dlq',
      postId: 'post-1',
      accountId: 'acc-1',
      platform: 'x',
      status: 'dlq',
      attempt: 3,
      maxAttempts: 5,
      nextRunAt: new Date().toISOString(),
      lockedBy: null,
      lockedAt: null,
      idempotencyKey: 'post-1:target:target-post-1-x',
      lastError: 'boom',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }]);

    const first = await sched.createJobsForPost('post-1', { recoverTerminal: true });
    const second = await sched.createJobsForPost('post-1', { recoverTerminal: true });
    expect(first).toEqual(['job-dlq']);
    expect(second).toEqual(['job-dlq']);
    const recovered = await db.getJob('job-dlq');
    expect(recovered?.status).toBe('pending');
    expect(recovered?.attempt).toBe(0);
    expect(recovered?.idempotencyKey).toBe('post-1:target:target-post-1-x');
  });

  it('does not auto-recover a DLQ job with an open platform attempt', async () => {
    const fake = (db as any).db as FakeD1Database;
    fake.seed('post_platform_targets', [{ ...makeTarget('post-1', 'x'), status: 'failed' }]);
    fake.seed('publish_jobs', [{
      id: 'job-dlq',
      postId: 'post-1',
      accountId: 'acc-1',
      platform: 'x',
      status: 'dlq',
      attempt: 1,
      maxAttempts: 5,
      nextRunAt: new Date().toISOString(),
      lockedBy: null,
      lockedAt: null,
      idempotencyKey: 'post-1:target:target-post-1-x',
      lastError: 'network',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }]);
    fake.seed('delivery_attempts', [{
      id: 'attempt-open',
      targetId: 'target-post-1-x',
      jobId: 'job-dlq',
      postId: 'post-1',
      platform: 'x',
      attempt: 1,
      status: 'started',
      startedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    }]);

    const ids = await sched.createJobsForPost('post-1', { recoverTerminal: true });
    expect(ids).toEqual([]);
    expect((await db.getJob('job-dlq'))?.status).toBe('dlq');
    expect((await db.getTarget('target-post-1-x'))?.uncertainAt).toBeTruthy();
  });

  it('does not automatically retry a platform 5xx response to a publish write', async () => {
    const failing = new FakeAdapter();
    failing.publish = async (input: any) => {
      failing.publishCalls.push(input);
      throw new AdapterError('x', 'UPSTREAM_500', 'gateway error', 500, true);
    };
    adapters.set('x', failing);
    sched = makeScheduler(db, adapters);
    const fake = (db as any).db as FakeD1Database;
    fake.seed('publish_jobs', []);
    const ids = await sched.createJobsForPost('post-1');
    const job = await db.getJob(ids[0]);
    const enriched: DueJobWithContext = {
      ...job!,
      post: makePost(),
      account: makeAccount('x'),
      target: makeTarget('post-1', 'x'),
    };

    await sched.processJob(enriched, 'worker-1', []);
    expect(failing.publishCalls.length).toBe(1);
    expect((await db.getJob(ids[0]))?.status).toBe('dlq');
    expect((await db.getTarget('target-post-1-x'))?.uncertainAt).toBeTruthy();
  });

  it('redacts secrets and personal data from persisted platform errors', async () => {
    const failing = new FakeAdapter();
    failing.publish = async (input: any) => {
      failing.publishCalls.push(input);
      throw new AdapterError(
        'x',
        'API_ERROR',
        'Platform API returned HTTP 400: Authorization: Bearer sk-live-secret access_token=oauth-secret Cookie: session=abc123 contact victim@example.com {"refresh_token":"refresh-secret"}',
        400,
        false,
        { access_token: 'raw-secret', email: 'victim@example.com' },
      );
    };
    adapters.set('x', failing);
    sched = makeScheduler(db, adapters);
    const fake = (db as any).db as FakeD1Database;
    fake.seed('publish_jobs', []);
    const ids = await sched.createJobsForPost('post-1');
    const job = await db.getJob(ids[0]);
    const enriched: DueJobWithContext = {
      ...job!,
      post: makePost(),
      account: makeAccount('x'),
      target: makeTarget('post-1', 'x'),
    };

    await sched.processJob(enriched, 'worker-1', []);

    const target = await db.getTarget('target-post-1-x');
    const logs = await db.queryAll<Record<string, unknown>>('SELECT * FROM publish_logs');
    const attempts = await db.queryAll<Record<string, unknown>>('SELECT * FROM delivery_attempts');
    const audits = await db.queryAll<Record<string, unknown>>('SELECT * FROM audit_logs');
    const persisted = JSON.stringify({ target, logs, attempts, audits });

    expect(target?.errorMessage).toContain('HTTP 400');
    for (const secret of [
      'sk-live-secret',
      'oauth-secret',
      'session=abc123',
      'victim@example.com',
      'refresh-secret',
      'raw-secret',
    ]) {
      expect(persisted).not.toContain(secret);
    }
    expect(persisted).toContain('[REDACTED]');
  });

  it('does not publish a job whose post was cancelled before the claim', async () => {
    const fake = (db as any).db as FakeD1Database;
    fake.seed('posts', [{ ...makePost(), status: 'cancelled' }]);
    fake.seed('publish_jobs', []);
    const ids = await sched.createJobsForPost('post-1');
    const job = await db.getJob(ids[0]);
    const enriched: DueJobWithContext = {
      ...job!,
      post: { ...makePost(), status: 'cancelled' },
      account: makeAccount('x'),
      target: makeTarget('post-1', 'x'),
    };
    await sched.processJob(enriched, 'worker-1', []);
    expect(adapters.get('x')!.publishCalls.length).toBe(0);
  });
});
