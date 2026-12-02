/**
 * Post service: CRUD + scheduling + immediate publish orchestration.
 *
 * A post is one logical piece of content with one or more platform targets.
 * Platform targets are independent delivery records; a failure on one target
 * never cancels another target. Adapter-specific content is stored in
 * posts.platform_overrides and resolved by each adapter.
 */

import type { Database } from '../db';
import type {
  Post,
  PostPlatformTarget,
  Platform,
  PlatformOverrides,
  DeliveryState,
  PublishJob,
  DeliveryAttempt,
} from '../types';
import { Scheduler } from './scheduler';

type QueueLike = { send(body: unknown): Promise<unknown> };

export type CreatePostInput = {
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
  platformOverrides?: PlatformOverrides | null;
  targets: Array<{ accountId: string; platform: Platform; scheduledAt?: string | null }>;
};

export type DeliveryView = {
  target: PostPlatformTarget;
  state: DeliveryState;
  job: PublishJob | null;
  attempts: DeliveryAttempt[];
};

export function deriveDeliveryState(target: PostPlatformTarget, job: PublishJob | null): DeliveryState {
  if (target.uncertainAt) return 'uncertain';
  if (target.status === 'published') return 'published';
  if (target.status === 'cancelled') return 'cancelled';
  if (target.status === 'publishing') return 'processing';
  if (target.status === 'failed') {
    if (job?.status === 'pending' || job?.status === 'failed') {
      return (job.attempt ?? 0) > 0 ? 'retrying' : 'failed';
    }
    return 'failed';
  }
  if (target.status === 'scheduled') {
    if (job?.status === 'pending' && (job.attempt ?? 0) > 0) return 'retrying';
    return job?.status === 'pending' ? 'queued' : 'scheduled';
  }
  return 'draft';
}

export class PostService {
  constructor(
    private readonly db: Database,
    private readonly scheduler: Scheduler,
    private readonly queue?: QueueLike,
  ) {}

  async createPost(input: CreatePostInput): Promise<{
    post: Post;
    targets: PostPlatformTarget[];
    jobIds: string[];
    idempotentReplay: boolean;
  }> {
    // Database-backed idempotency: the same key never creates a second post.
    const existing = await this.db.getPostByIdempotencyKey(input.userId, input.idempotencyKey);
    if (existing) {
      // A previous attempt may have crashed after inserting the post and before
      // creating every target/job. Replays complete missing records instead of
      // returning a permanently half-created post.
      let targets = await this.db.listTargetsByPost(existing.id);
      if (existing.status !== 'published' && existing.status !== 'cancelled') {
        for (const t of input.targets) {
          if (targets.some((x) => x.accountId === t.accountId && x.platform === t.platform)) continue;
          const targetKey = `${existing.id}:${t.platform}:${t.accountId}`;
          const status = existing.status === 'draft' ? 'draft' : 'scheduled';
          await this.db.createTarget({
            postId: existing.id,
            accountId: t.accountId,
            platform: t.platform,
            status,
            scheduledAt: t.scheduledAt ?? existing.scheduledAt ?? null,
            retryCount: 0,
            maxRetries: 5,
            idempotencyKey: targetKey,
          });
        }
        targets = await this.db.listTargetsByPost(existing.id);
      }
      if (existing.status === 'scheduled' || existing.status === 'publishing') {
        await this.scheduler.createJobsForPost(existing.id);
      }
      const jobs = await this.db.listJobsByPost(existing.id);
      return { post: existing, targets, jobIds: jobs.map((j) => j.id), idempotentReplay: true };
    }

    const post: Post = {
      id: '',
      userId: input.userId,
      title: input.title ?? null,
      body: input.body,
      status: input.status ?? 'draft',
      scheduledAt: input.scheduledAt ?? null,
      publishedAt: null,
      timezone: null,
      language: input.language ?? null,
      brandVoice: input.brandVoice ?? null,
      mediaIds: input.mediaIds ?? [],
      aiGenerated: input.aiGenerated ?? false,
      aiPrompt: input.aiPrompt ?? null,
      idempotencyKey: input.idempotencyKey,
      platformOverrides: input.platformOverrides ?? null,
      createdAt: '',
      updatedAt: '',
    };

    const id = await this.db.createPost(post);
    post.id = id;

    const targets: PostPlatformTarget[] = [];
    for (const t of input.targets) {
      const targetKey = `${id}:${t.platform}:${t.accountId}`;
      const targetId = await this.db.createTarget({
        postId: id,
        accountId: t.accountId,
        platform: t.platform,
        status: post.status,
        scheduledAt: t.scheduledAt ?? null,
        retryCount: 0,
        maxRetries: 5,
        idempotencyKey: targetKey,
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
        uncertainAt: null,
        idempotencyKey: targetKey,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }

    let jobIds: string[] = [];
    if (post.status === 'scheduled') {
      jobIds = await this.scheduler.createJobsForPost(id);
    }

    return { post, targets, jobIds, idempotentReplay: false };
  }

  async getPost(id: string): Promise<Post | null> {
    return this.db.getPost(id);
  }

  async listPosts(
    userId: string,
    opts?: {
      status?: 'draft' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'cancelled';
      limit?: number;
      offset?: number;
    },
  ) {
    return this.db.listPosts(userId, opts);
  }

  async updatePost(
    id: string,
    updates: Partial<
      Pick<
        Post,
        | 'title'
        | 'body'
        | 'status'
        | 'scheduledAt'
        | 'language'
        | 'brandVoice'
        | 'mediaIds'
        | 'aiPrompt'
        | 'platformOverrides'
      >
    >,
  ): Promise<void> {
    await this.db.updatePost(id, updates);
    const post = await this.db.getPost(id);
    if (!post) return;
    if (post.status === 'scheduled') {
      // Keep target schedule in sync with the post, then deduplicate jobs.
      const scheduledAt = post.scheduledAt ?? new Date().toISOString();
      const targets = await this.db.listTargetsByPost(id);
      for (const target of targets) {
        if (target.platformPostId || target.uncertainAt || target.status === 'cancelled' || target.status === 'published') continue;
        await this.db.updateTarget(target.id, { status: 'scheduled', scheduledAt });
      }
      await this.scheduler.createJobsForPost(id);
    }
  }

  async deletePost(id: string): Promise<void> {
    await this.db.deletePost(id);
  }

  async publishNow(postId: string, userId: string): Promise<{ processed: number; skipped: number; jobIds: string[] }> {
    const post = await this.db.getPost(postId);
    if (!post) throw new Error('Post not found');
    if (post.userId !== userId) throw new Error('Not authorized');

    const targets = await this.db.listTargetsByPost(postId);
    if (targets.length === 0) throw new Error('Post has no platform targets');
    if (post.status === 'cancelled') throw new Error('Post is cancelled');
    if (post.status === 'published') {
      const jobs = await this.db.listJobsByPost(postId);
      return { processed: 0, skipped: jobs.length, jobIds: jobs.map((j) => j.id) };
    }

    const send = async (ids: string[]) => {
      if (!this.queue) return;
      for (const jobId of ids) {
        try {
          await this.queue.send({ jobId, postId });
        } catch {
          // The durable pending job remains; cron is the fallback.
        }
      }
    };

    // A previous "publish" may have crashed after changing the post status but
    // before creating every job. Re-running publish repairs that state.
    if (post.status === 'publishing') {
      const repaired = await this.scheduler.createJobsForPost(postId);
      await send(repaired);
      const jobs = await this.db.listJobsByPost(postId);
      return { processed: repaired.length, skipped: jobs.length - repaired.length, jobIds: jobs.map((j) => j.id) };
    }

    const now = new Date().toISOString();
    for (const target of targets) {
      if (target.platformPostId || target.uncertainAt || target.status === 'cancelled' || target.status === 'published') continue;
      await this.db.updateTarget(target.id, {
        status: 'scheduled',
        scheduledAt: now,
      });
    }
    await this.db.updatePost(postId, { status: 'publishing', publishedAt: null });
    const jobIds = await this.scheduler.createJobsForPost(postId);
    await send(jobIds);
    return { processed: jobIds.length, skipped: 0, jobIds };
  }

  async cancelPost(postId: string, userId: string): Promise<void> {
    const post = await this.db.getPost(postId);
    if (!post) throw new Error('Post not found');
    if (post.userId !== userId) throw new Error('Not authorized');
    if (post.status === 'published') throw new Error('Published posts cannot be cancelled');

    await this.db.updatePost(postId, { status: 'cancelled' });
    const targets = await this.db.listTargetsByPost(postId);
    for (const target of targets) {
      if (target.status === 'draft' || target.status === 'scheduled' || target.status === 'publishing') {
        await this.db.updateTarget(target.id, { status: 'cancelled', errorCode: 'CANCELLED', errorMessage: 'Cancelled by user' });
      }
    }
    await this.db.cancelJobsForPost(postId);
  }

  async getDeliveries(postId: string, userId: string): Promise<{ post: Post; deliveries: DeliveryView[]; partial: boolean } | null> {
    const post = await this.db.getPost(postId);
    if (!post || post.userId !== userId) return null;
    const [targets, jobs, attempts] = await Promise.all([
      this.db.listTargetsByPost(postId),
      this.db.listJobsByPost(postId),
      this.db.listDeliveryAttempts(postId),
    ]);
    const deliveries = targets.map((target) => {
      const job = jobs.find((j) => j.accountId === target.accountId && j.platform === target.platform) ?? null;
      return {
        target,
        state: deriveDeliveryState(target, job),
        job,
        attempts: attempts.filter((a) => a.targetId === target.id),
      };
    });
    const successes = deliveries.filter((d) => d.state === 'published').length;
    const failures = deliveries.filter((d) => d.state === 'failed' || d.state === 'uncertain').length;
    return { post, deliveries, partial: successes > 0 && failures > 0 };
  }

  async listRecentDeliveries(userId: string, limit = 50): Promise<DeliveryView[]> {
    const posts = await this.db.listPosts(userId, { limit });
    const out: DeliveryView[] = [];
    for (const post of posts) {
      const [targets, jobs, attempts] = await Promise.all([
        this.db.listTargetsByPost(post.id),
        this.db.listJobsByPost(post.id),
        this.db.listDeliveryAttempts(post.id),
      ]);
      for (const target of targets) {
        const job = jobs.find((j) => j.accountId === target.accountId && j.platform === target.platform) ?? null;
        out.push({
          target,
          state: deriveDeliveryState(target, job),
          job,
          attempts: attempts.filter((a) => a.targetId === target.id),
        });
      }
    }
    return out.slice(0, limit);
  }
}
