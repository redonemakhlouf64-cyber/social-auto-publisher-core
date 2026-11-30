/**
 * Scheduler tests: duplicate prevention, job locking, retry/backoff, DLQ.
 * Uses the fake D1 database and a fake adapter registry.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FakeD1Database } from './mocks/d1';
import { Database } from '../src/db';
import { Scheduler, DueJobWithContext } from '../src/services/scheduler';
import { AdapterRegistry } from '../src/adapters/registry';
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
      const err: any = new Error('boom');
      err.retryable = true;
      throw err;
    }
    if (this.failOnce) {
      this.failOnce = false;
      const err: any = new Error('temporary');
      err.retryable = true;
      throw err;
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
  return new Scheduler(db, registry, { DEFAULT_TIMEZONE: 'UTC' });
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
    expect(updated.status).toBe('completed');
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

    let lastResult: any = null;
    for (let i = 0; i < 6; i++) {
      lastResult = await sched.processJob(enriched, 'worker-1', []);
      const updated = await db.getJob(ids[0]);
      enriched.attempt = updated.attempt;
      enriched.target = { ...updated, platformPostId: null } as any;
      if (updated.status === 'dlq') break;
    }
    const final = await db.getJob(ids[0]);
    expect(final.status).toBe('dlq');
    expect(failing.publishCalls.length).toBe(5); // max attempts
  });
});
