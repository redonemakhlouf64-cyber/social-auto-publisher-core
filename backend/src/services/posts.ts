/**
 * Post service: CRUD + scheduling + immediate publish orchestration.
 */

import type { Database } from '../db';
import type { Post, PostPlatformTarget, Platform } from '../types';
import { Scheduler } from './scheduler';

export class PostService {
  constructor(
    private readonly db: Database,
    private readonly scheduler: Scheduler,
  ) {}

  async createPost(input: {
    userId: string;
    title?: string | null;
    body: string;
    status?: 'draft' | 'scheduled';
    scheduledAt?: string | null;
    language?: string | null;
    brandVoice?: string | null;
    mediaIds?: string[];
    aiGenerated?: boolean;
    aiPrompt?: string | null;
    idempotencyKey: string;
    targets: Array<{ accountId: string; platform: Platform; scheduledAt?: string | null }>;
  }): Promise<{ post: Post; targets: PostPlatformTarget[]; jobIds: string[] }> {
    const post: Post = {
      id: '', // filled by DB
      userId: input.userId,
      title: input.title ?? null,
      body: input.body,
      status: input.status ?? 'draft',
      scheduledAt: input.scheduledAt ?? null,
      publishedAt: null,
      timezone: input.targets[0]?.scheduledAt ? undefined : undefined,
      language: input.language ?? null,
      brandVoice: input.brandVoice ?? null,
      mediaIds: input.mediaIds ?? [],
      aiGenerated: input.aiGenerated ?? false,
      aiPrompt: input.aiPrompt ?? null,
      idempotencyKey: input.idempotencyKey,
      createdAt: '',
      updatedAt: '',
    };

    const id = await this.db.createPost(post);
    post.id = id;

    const targets: PostPlatformTarget[] = [];
    for (const t of input.targets) {
      const targetId = await this.db.createTarget({
        postId: id,
        accountId: t.accountId,
        platform: t.platform,
        status: post.status,
        scheduledAt: t.scheduledAt ?? null,
        retryCount: 0,
        maxRetries: 5,
      });
      targets.push({
        id: targetId,
        postId: id,
        accountId: t.accountId,
        platform: t.platform,
        status: post.status,
        scheduledAt: t.scheduledAt ?? null,
        retryCount: 0,
        maxRetries: 5,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }

    let jobIds: string[] = [];
    if (post.status === 'scheduled') {
      jobIds = await this.scheduler.createJobsForPost(id);
    }

    return { post, targets, jobIds };
  }

  async getPost(id: string): Promise<Post | null> {
    return this.db.getPost(id);
  }

  async listPosts(userId: string, opts?: { status?: 'draft' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'cancelled'; limit?: number; offset?: number }) {
    return this.db.listPosts(userId, opts);
  }

  async updatePost(id: string, updates: Partial<Pick<Post, 'title' | 'body' | 'status' | 'scheduledAt' | 'language' | 'brandVoice' | 'mediaIds' | 'aiPrompt'>>): Promise<void> {
    await this.db.updatePost(id, updates);
    // If rescheduling a scheduled post, recreate jobs with new times.
    if (updates.status === 'scheduled' || updates.scheduledAt !== undefined) {
      const post = await this.db.getPost(id);
      if (post) {
        // Mark old jobs not yet processing as failed/cancelled and recreate.
        // Simplest correct approach: recreate pending jobs.
        await this.scheduler.createJobsForPost(id);
      }
    }
  }

  async deletePost(id: string): Promise<void> {
    await this.db.deletePost(id);
  }

  async publishNow(postId: string, userId: string): Promise<{ processed: number; skipped: number }> {
    const post = await this.db.getPost(postId);
    if (!post) throw new Error('Post not found');
    if (post.userId !== userId) throw new Error('Not authorized');
    await this.db.updatePost(postId, { status: 'publishing', publishedAt: new Date().toISOString() });
    const jobIds = await this.scheduler.createJobsForPost(postId);
    // Jobs are processed by the queue; here we just enqueue them (they're already pending in DB).
    return { processed: jobIds.length, skipped: 0 };
  }
}
