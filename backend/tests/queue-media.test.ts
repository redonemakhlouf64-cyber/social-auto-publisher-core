import { describe, it, expect } from 'vitest';
import { FakeD1Database } from './mocks/d1';
import { Database } from '../src/db';
import { QueueProcessor } from '../src/services/queue';

function setup(mediaUserId: string) {
  const fake = new FakeD1Database();
  const db = new Database(fake as any);
  fake.seed('posts', [{
    id: 'post-1',
    userId: 'owner',
    body: 'Hello',
    status: 'scheduled',
    mediaIds: ['media-1'],
    idempotencyKey: 'post-key',
    aiGenerated: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }]);
  fake.seed('social_accounts', [{
    id: 'acc-1',
    userId: 'owner',
    platform: 'x',
    platformAccountId: 'x-remote',
    accessTokenEncrypted: 'encrypted',
    isActive: true,
    connectedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }]);
  fake.seed('post_platform_targets', [{
    id: 'target-1',
    postId: 'post-1',
    accountId: 'acc-1',
    platform: 'x',
    status: 'scheduled',
    retryCount: 0,
    maxRetries: 5,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }]);
  fake.seed('publish_jobs', [{
    id: 'job-1',
    postId: 'post-1',
    accountId: 'acc-1',
    platform: 'x',
    status: 'pending',
    attempt: 0,
    maxAttempts: 5,
    nextRunAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }]);
  fake.seed('media', [{
    id: 'media-1',
    userId: mediaUserId,
    filename: 'image.jpg',
    contentType: 'image/jpeg',
    sizeBytes: 2,
    r2Key: 'media/owner/x/image.jpg',
    r2Url: 'https://example.com/image.jpg',
    usageCount: 0,
    createdAt: new Date().toISOString(),
  }]);
  return { fake, db };
}

describe('queue media ownership', () => {
  it('refuses to fetch media owned by another user', async () => {
    const { db } = setup('someone-else');
    let schedulerCalls = 0;
    const processor = new QueueProcessor(
      { send: async () => undefined } as any,
      { get: async () => ({ arrayBuffer: async () => new ArrayBuffer(2) }) } as any,
      db,
      { processJob: async () => { schedulerCalls++; } } as any,
      'worker-1',
    );

    await expect(processor.processOne('job-1')).rejects.toThrow('does not belong to this post owner');
    expect(schedulerCalls).toBe(0);
  });

  it('fetches owner media and passes it to the scheduler', async () => {
    const { db } = setup('owner');
    let received: unknown[] = [];
    const processor = new QueueProcessor(
      { send: async () => undefined } as any,
      { get: async () => ({ arrayBuffer: async () => new ArrayBuffer(2) }) } as any,
      db,
      { processJob: async (_job: unknown, _worker: string, media: unknown[]) => { received = media; } } as any,
      'worker-1',
    );

    await processor.processOne('job-1');
    expect(received).toHaveLength(1);
  });
});
