import { describe, it, expect, beforeEach } from 'vitest';
import { FakeD1Database } from './mocks/d1';
import { Database } from '../src/db';
import { PostService } from '../src/services/posts';
import { normalisePostPatch, normalisePostPayload } from '../src/services/publishing';
import { Scheduler, DueJobWithContext } from '../src/services/scheduler';
import { AdapterRegistry } from '../src/adapters/registry';
import { AdapterError } from '../src/adapters/base';
import { SocialAccount, Platform } from '../src/types';

function makeDb(): Database {
  return new Database(new FakeD1Database() as any);
}

function account(platform: Platform, id = `acc-${platform}`, metadata: string | null = null): SocialAccount {
  return {
    id,
    userId: 'owner',
    platform,
    platformAccountId: `${platform}-remote`,
    platformAccountName: `${platform} account`,
    accessTokenEncrypted: 'encrypted',
    accessTokenExpiresAt: null,
    refreshTokenEncrypted: null,
    scope: null,
    metadata,
    isActive: true,
    connectedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function seed(db: Database, accounts: SocialAccount[]) {
  const fake = (db as any).db as FakeD1Database;
  fake.seed('social_accounts', accounts);
  fake.seed('media', [
    { id: 'media-1', user_id: 'owner', filename: 'image.jpg', content_type: 'image/jpeg', size_bytes: 10, r2_key: 'media/owner/x/image.jpg', r2_url: 'https://example.com/image.jpg' },
  ]);
  fake.seed('posts', []);
  fake.seed('post_platform_targets', []);
  fake.seed('publish_jobs', []);
  fake.seed('publish_logs', []);
  fake.seed('delivery_attempts', []);
}

class OkAdapter {
  calls: any[] = [];
  async publish(input: any) {
    this.calls.push(input);
    return { platform: input.target.platform, status: 'success', platformPostId: `p-${input.target.platform}`, platformUrl: 'https://example.com/p', publishedAt: new Date().toISOString() };
  }
}

class FailingAdapter {
  calls: any[] = [];
  async publish(input: any) {
    this.calls.push(input);
    throw new AdapterError(input.target.platform, 'API_ERROR', 'rejected', 400, false);
  }
}

class UncertainAdapter {
  async publish(): Promise<any> {
    throw new TypeError('fetch failed');
  }
}

function makeScheduler(db: Database, adapters: Map<Platform, any>) {
  const registry = new AdapterRegistry({} as any);
  (registry as any).get = (p: Platform) => adapters.get(p);
  (registry as any).has = (p: Platform) => adapters.has(p);
  return new Scheduler(db, registry);
}

describe('unified publishing', () => {
  let db: Database;
  beforeEach(() => {
    db = makeDb();
  });

  it('resolves platforms and applies per-platform overrides', async () => {
    seed(db, [account('x'), account('facebook', 'acc-facebook'), account('pinterest', 'acc-pin', JSON.stringify({ selectedBoardId: 'board-1' }))]);
    const input = await normalisePostPayload(db, 'owner', {
      text: 'One post everywhere',
      platforms: ['x', 'facebook', 'pinterest'],
      mediaIds: ['media-1'],
      platformOverrides: {
        x: { text: 'Short X copy' },
        pinterest: { title: 'Pin title', description: 'Pin description', boardId: 'board-2' },
      },
      idempotencyKey: 'idem-1',
    });
    expect(input.targets).toHaveLength(3);
    expect(input.platformOverrides?.x?.text).toBe('Short X copy');
    expect(input.targets.find((t) => t.platform === 'pinterest')?.accountId).toBe('acc-pin');
  });

  it('rejects X text over 280 characters', async () => {
    seed(db, [account('x')]);
    await expect(
      normalisePostPayload(db, 'owner', {
        text: 'x',
        platforms: ['x'],
        platformOverrides: { x: { text: 'a'.repeat(281) } },
      }),
    ).rejects.toMatchObject({ code: 'PLATFORM_VALIDATION' });
  });

  it('keeps explicit drafts as drafts even when a future schedule is supplied', async () => {
    seed(db, [account('x')]);
    const input = await normalisePostPayload(db, 'owner', {
      text: 'Draft only',
      platforms: ['x'],
      status: 'draft',
      scheduledAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      idempotencyKey: 'draft-with-date',
    });
    expect(input.status).toBe('draft');
    expect(input.scheduledAt).toBeNull();
  });

  it('derives a scheduled post from a target schedule', async () => {
    seed(db, [account('x')]);
    const at = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const input = await normalisePostPayload(db, 'owner', {
      text: 'Scheduled',
      targets: [{ platform: 'x', scheduledAt: at }],
      idempotencyKey: 'target-schedule',
    });
    expect(input.status).toBe('scheduled');
    expect(input.scheduledAt).toBe(at);
  });

  it('allows an incomplete Pinterest draft but requires media and a board when scheduling', async () => {
    seed(db, [account('pinterest', 'acc-pin')]);
    const draft = await normalisePostPayload(db, 'owner', {
      text: 'Pin',
      platforms: ['pinterest'],
      platformOverrides: { pinterest: { boardId: 'board-1' } },
      status: 'draft',
    });
    expect(draft.status).toBe('draft');

    await expect(
      normalisePostPayload(db, 'owner', {
        text: 'Pin',
        platforms: ['pinterest'],
        platformOverrides: { pinterest: { boardId: 'board-1' } },
        scheduledAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      }),
    ).rejects.toMatchObject({ code: 'PLATFORM_VALIDATION' });
  });

  it('is idempotent for repeated create requests', async () => {
    seed(db, [account('x')]);
    const scheduler = makeScheduler(db, new Map([['x', new OkAdapter()]]));
    const svc = new PostService(db, scheduler);
    const input = await normalisePostPayload(db, 'owner', {
      text: 'Hello',
      platforms: ['x'],
      idempotencyKey: 'same-key',
    });
    const a = await svc.createPost(input);
    const b = await svc.createPost(input);
    expect(b.idempotentReplay).toBe(true);
    expect(b.post.id).toBe(a.post.id);
    expect((await db.listTargetsByPost(a.post.id)).length).toBe(1);
  });

  it('records partial success without cancelling successful deliveries', async () => {
    seed(db, [account('x'), account('pinterest', 'acc-pin', JSON.stringify({ selectedBoardId: 'b1' }))]);
    const x = new OkAdapter();
    const pin = new FailingAdapter();
    const scheduler = makeScheduler(db, new Map<Platform, any>([['x', x], ['pinterest', pin]]));
    const svc = new PostService(db, scheduler);
    const created = await svc.createPost(
      await normalisePostPayload(db, 'owner', {
        text: 'Hello',
        platforms: ['x', 'pinterest'],
        mediaIds: ['media-1'],
        idempotencyKey: 'partial-1',
      }),
    );
    await svc.publishNow(created.post.id, 'owner');
    const jobs = await db.listJobsByPost(created.post.id);
    for (const job of jobs) {
      const target = (await db.listTargetsByPost(created.post.id)).find(
        (t) => t.accountId === job.accountId && t.platform === job.platform,
      )!;
      const enriched: DueJobWithContext = {
        ...job,
        post: (await db.getPost(created.post.id))!,
        account: (await db.getAccount(job.accountId))!,
        target,
      };
      await scheduler.processJob(enriched, 'worker-1', []);
    }
    const result = await svc.getDeliveries(created.post.id, 'owner');
    expect(result).not.toBeNull();
    expect(result!.partial).toBe(true);
    expect(result!.deliveries.find((d) => d.target.platform === 'x')?.state).toBe('published');
    expect(result!.deliveries.find((d) => d.target.platform === 'pinterest')?.state).toBe('failed');
  });

  it('marks no-response failures uncertain and never retries them', async () => {
    seed(db, [account('x')]);
    const scheduler = makeScheduler(db, new Map<Platform, any>([['x', new UncertainAdapter()]]));
    const svc = new PostService(db, scheduler);
    const created = await svc.createPost(
      await normalisePostPayload(db, 'owner', { text: 'Hello', platforms: ['x'], idempotencyKey: 'uncertain-1' }),
    );
    await svc.publishNow(created.post.id, 'owner');
    const jobs = await db.listJobsByPost(created.post.id);
    const job = jobs[0];
    const target = (await db.listTargetsByPost(created.post.id))[0];
    const enriched: DueJobWithContext = {
      ...job,
      post: (await db.getPost(created.post.id))!,
      account: (await db.getAccount(job.accountId))!,
      target,
    };
    const result = await scheduler.processJob(enriched, 'worker-1', []);
    expect(result.processed).toBe(true);
    const updatedTarget = (await db.listTargetsByPost(created.post.id))[0];
    expect(updatedTarget.uncertainAt).toBeTruthy();
    expect((await db.getJob(job.id))?.status).toBe('dlq');
    const deliveries = await svc.getDeliveries(created.post.id, 'owner');
    expect(deliveries!.deliveries[0].state).toBe('uncertain');
    expect(deliveries!.deliveries[0].attempts.length).toBeGreaterThanOrEqual(2);
  });

  it('fails clearly instead of leaving a post stuck when every delivery is uncertain', async () => {
    seed(db, [account('x')]);
    const svc = new PostService(db, makeScheduler(db, new Map<Platform, any>([['x', new OkAdapter()]])));
    const created = await svc.createPost(
      await normalisePostPayload(db, 'owner', { text: 'Hello', platforms: ['x'], idempotencyKey: 'blocked-1' }),
    );
    const target = (await db.listTargetsByPost(created.post.id))[0];
    await db.updateTarget(target.id, {
      status: 'failed',
      uncertainAt: new Date().toISOString(),
      errorCode: 'UNCERTAIN',
      errorMessage: 'confirm required',
    });

    const result = await svc.publishNow(created.post.id, 'owner');
    expect(result.blocked).toBe(true);
    expect(result.jobIds).toEqual([]);
    expect((await db.getPost(created.post.id))?.status).toBe('failed');
  });

  it('validates PATCH media ownership and rejects foreign or missing media', async () => {
    seed(db, [account('x')]);
    const fake = (db as any).db as FakeD1Database;
    fake.seed('media', [
      { id: 'media-owner', user_id: 'owner', filename: 'owner.jpg', content_type: 'image/jpeg', size_bytes: 10, r2_key: 'media/owner/x/owner.jpg', r2_url: 'https://example.com/owner.jpg' },
      { id: 'media-other', user_id: 'other', filename: 'other.jpg', content_type: 'image/jpeg', size_bytes: 10, r2_key: 'media/other/x/other.jpg', r2_url: 'https://example.com/other.jpg' },
    ]);
    const svc = new PostService(db, makeScheduler(db, new Map<Platform, any>([['x', new OkAdapter()]])));
    const created = await svc.createPost(
      await normalisePostPayload(db, 'owner', { text: 'Hello', platforms: ['x'], idempotencyKey: 'patch-media-1' }),
    );
    const targets = await db.listTargetsByPost(created.post.id);

    await expect(
      normalisePostPatch({
        db,
        userId: 'owner',
        post: created.post,
        targets,
        payload: { mediaIds: ['media-other'] },
      }),
    ).rejects.toMatchObject({ code: 'MEDIA_NOT_FOUND' });

    await expect(
      normalisePostPatch({
        db,
        userId: 'other',
        post: created.post,
        targets,
        payload: { mediaIds: ['media-owner'] },
      }),
    ).rejects.toMatchObject({ code: 'MEDIA_NOT_FOUND' });

    await expect(
      normalisePostPatch({
        db,
        userId: 'owner',
        post: created.post,
        targets,
        payload: { mediaIds: ['missing-media'] },
      }),
    ).rejects.toMatchObject({ code: 'MEDIA_NOT_FOUND' });
  });

  it('strictly validates PATCH fields and platform overrides', async () => {
    seed(db, [account('x')]);
    const svc = new PostService(db, makeScheduler(db, new Map<Platform, any>([['x', new OkAdapter()]])));
    const created = await svc.createPost(
      await normalisePostPayload(db, 'owner', { text: 'Hello', platforms: ['x'], idempotencyKey: 'patch-schema-1' }),
    );
    const targets = await db.listTargetsByPost(created.post.id);

    await expect(
      normalisePostPatch({
        db,
        userId: 'owner',
        post: created.post,
        targets,
        payload: { mediaIds: 'media-1' },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_MEDIA' });

    await expect(
      normalisePostPatch({
        db,
        userId: 'owner',
        post: created.post,
        targets,
        payload: { platformOverrides: { x: { link: 'javascript:alert(1)' } } },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_URL' });

    await expect(
      normalisePostPatch({
        db,
        userId: 'owner',
        post: created.post,
        targets,
        payload: { platformOverrides: { x: { text: 'a'.repeat(281) } } },
      }),
    ).rejects.toMatchObject({ code: 'PLATFORM_VALIDATION' });

    await expect(
      normalisePostPatch({
        db,
        userId: 'owner',
        post: created.post,
        targets,
        payload: { body: 'Updated', idempotencyKey: 'not-allowed' },
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_FIELD' });

    await expect(
      normalisePostPatch({
        db,
        userId: 'owner',
        post: created.post,
        targets,
        payload: { platformOverrides: { x: { unexpected: 'value' } } },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_OVERRIDE' });
  });

  it('reconciles an uncertain delivery with an operator-supplied platform ID', async () => {
    seed(db, [account('x')]);
    const scheduler = makeScheduler(db, new Map<Platform, any>([['x', new OkAdapter()]]));
    const svc = new PostService(db, scheduler);
    const created = await svc.createPost(
      await normalisePostPayload(db, 'owner', { text: 'Hello', platforms: ['x'], idempotencyKey: 'reconcile-1' }),
    );
    await svc.publishNow(created.post.id, 'owner');
    const target = (await db.listTargetsByPost(created.post.id))[0];
    await db.updateTarget(target.id, {
      status: 'failed',
      uncertainAt: new Date().toISOString(),
      errorCode: 'UNCERTAIN',
      errorMessage: 'confirm required',
    });
    const job = (await db.listJobsByPost(created.post.id))[0];
    await db.moveJobToDLQ(job.id);

    const reconciled = await svc.reconcileDelivery(created.post.id, 'owner', target.id, {
      platformPostId: 'platform-123',
      platformUrl: 'https://example.com/platform-123',
    });
    expect(reconciled.status).toBe('published');
    expect(reconciled.platformPostId).toBe('platform-123');
    expect(reconciled.uncertainAt).toBeNull();
    expect((await db.getJob(job.id))?.status).toBe('completed');
    expect((await db.getPost(created.post.id))?.status).toBe('published');
    const deliveries = await svc.getDeliveries(created.post.id, 'owner');
    expect(deliveries?.deliveries[0].state).toBe('published');
  });

  it('keeps legitimate PATCH updates working', async () => {
    seed(db, [account('x')]);
    const svc = new PostService(db, makeScheduler(db, new Map<Platform, any>([['x', new OkAdapter()]])));
    const created = await svc.createPost(
      await normalisePostPayload(db, 'owner', { text: 'Hello', platforms: ['x'], idempotencyKey: 'patch-valid-1' }),
    );
    const targets = await db.listTargetsByPost(created.post.id);
    const updates = await normalisePostPatch({
      db,
      userId: 'owner',
      post: created.post,
      targets,
      payload: {
        body: 'Updated body',
        mediaIds: ['media-1'],
        platformOverrides: { x: { text: 'X copy', link: 'https://example.com/ok' } },
      },
    });
    await svc.updatePost(created.post.id, updates);
    const updated = await db.getPost(created.post.id);
    expect(updated?.body).toBe('Updated body');
    expect(updated?.mediaIds).toEqual(['media-1']);
    expect(updated?.platformOverrides?.x?.text).toBe('X copy');
    expect(updated?.platformOverrides?.x?.link).toBe('https://example.com/ok');
  });
});
