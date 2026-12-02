/**
 * Scheduling engine.
 *
 * Persistent source of truth: D1 records (publish_jobs + post_platform_targets).
 * Features:
 *  - Timezone-aware scheduled publishing (next_run_at stored per job)
 *  - Cron-based execution via listDueJobs()
 *  - Job locking (locked_by + locked_at; stale-lock release after 10 min)
 *  - Duplicate prevention: targets already published (platform_post_id set)
 *    are never re-published; posts carry idempotency keys
 *  - Retry with exponential backoff (1m, 2m, 4m, 8m, 16m, capped at 1h)
 *  - Failed-job management: max 5 attempts then DLQ
 *  - Recovery after Worker restarts: locks are stale-time based, so a crashed
 *    worker's jobs become eligible again after the lock TTL
 *  - Idempotent publication: a target with platform_post_id is skipped
 */

import type { Database } from '../db';
import type { PublishJob, PostPlatformTarget, SocialAccount, Post, MediaForPublish } from '../types';
import { AdapterRegistry } from '../adapters/registry';
import { RateLimitError, AdapterError } from '../adapters/base';
import { encrypt } from '../crypto';

const BASE_DELAY_MS = 60_000; // 1 minute
const MAX_ATTEMPTS = 5;

function isUncertainFailure(err: unknown): boolean {
  if (err instanceof RateLimitError) return false;
  if (err instanceof AdapterError && err.statusCode !== undefined) return false;
  if (err instanceof TypeError) return true;
  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
    return /fetch failed|network|timed? ?out|socket|econnreset|econnrefused/i.test(err.message);
  }
  return false;
}

export type DueJobWithContext = PublishJob & {
  post: Post;
  account: SocialAccount;
  target: PostPlatformTarget;
};

export class Scheduler {
  constructor(
    private readonly db: Database,
    private readonly registry: AdapterRegistry,
    private readonly encryptionSecret?: string,
  ) {}

  /**
   * Create publish jobs for all targets of a post. Skips already-published
   * targets and deduplicates by a deterministic per-target job key. Calling
   * this repeatedly (queue retry, workflow retry, double-click) is safe.
   */
  async createJobsForPost(postId: string): Promise<string[]> {
    const post = await this.db.getPost(postId);
    const targets = await this.db.listTargetsByPost(postId);
    const ids: string[] = [];
    const now = new Date().toISOString();
    for (const t of targets) {
      if (t.platformPostId || t.status === 'cancelled' || t.uncertainAt) continue;
      const key = `${postId}:target:${t.id}`;
      const nextRunAt = t.scheduledAt ?? post?.scheduledAt ?? now;
      const existing = await this.db.getJobByIdempotencyKey(key);
      if (existing) {
        if (existing.status === 'pending' || existing.status === 'failed') {
          await this.db.rescheduleJob(existing.id, nextRunAt);
          ids.push(existing.id);
        }
        continue;
      }
      const id = await this.db.createJob({
        postId,
        accountId: t.accountId,
        platform: t.platform,
        status: 'pending',
        attempt: 0,
        maxAttempts: MAX_ATTEMPTS,
        nextRunAt,
        idempotencyKey: key,
      });
      ids.push(id);
    }
    return ids;
  }

  /** List jobs due for execution, enriched with post/account/target context. */
  async listDueJobs(limit = 50): Promise<DueJobWithContext[]> {
    const jobs = await this.db.listDueJobs(limit);
    const out: DueJobWithContext[] = [];
    for (const job of jobs) {
      const post = await this.db.getPost(job.postId);
      const account = await this.db.getAccount(job.accountId);
      if (!post || !account) continue;
      const target = (await this.db.listTargetsByPost(job.postId)).find(
        (x) => x.platform === job.platform && x.accountId === job.accountId,
      );
      if (!target) continue;
      out.push({ ...job, post, account, target });
    }
    return out;
  }

  /**
   * Process a single due job: lock → publish → record. Fully idempotent.
   * `media` is fetched by the caller (queue processor) which has R2 access.
   */
  async processJob(
    job: DueJobWithContext,
    workerId: string,
    media: MediaForPublish[] = [],
  ): Promise<{ processed: boolean; skipped: boolean }> {
    // Terminal job or uncertain delivery must never be replayed implicitly.
    if (job.status === 'completed' || job.status === 'dlq' || job.target.uncertainAt) {
      return { processed: false, skipped: true };
    }
    // Duplicate prevention: already published?
    if (job.target.platformPostId) {
      await this.db.completeJob(job.id);
      await this.db.writeAuditLog({
        userId: job.post.userId,
        action: 'publish.skip.duplicate',
        targetType: 'publish_job',
        targetId: job.id,
        metadata: { platform: job.platform, reason: 'already_published', platformPostId: job.target.platformPostId },
      });
      return { processed: false, skipped: true };
    }

    if (job.post.status === 'cancelled') {
      await this.db.completeJob(job.id);
      await this.db.updateTarget(job.target.id, { status: 'cancelled' });
      await this.db.moveJobToDLQ(job.id);
      return { processed: false, skipped: true };
    }

    // Acquire lock; if another worker holds a fresh lock, skip.
    const locked = await this.db.lockJob(job.id, workerId);
    if (!locked) return { processed: false, skipped: true };

    try {
      const adapter = this.registry.get(job.platform);

      // Refresh expiring tokens before publishing (currently Pinterest).
      let account = job.account;
      const expiresAt = account.accessTokenExpiresAt ? Date.parse(account.accessTokenExpiresAt) : NaN;
      if (Number.isFinite(expiresAt) && expiresAt <= Date.now() + 5 * 60 * 1000 && adapter.refreshToken) {
        if (!this.encryptionSecret) throw new Error('ENCRYPTION_KEY is required to refresh social tokens.');
        const tokens = await adapter.refreshToken(account);
        await this.db.updateAccountTokens(account.id, {
          accessTokenEncrypted: await encrypt(this.encryptionSecret, tokens.accessToken),
          accessTokenExpiresAt: tokens.expiresInSeconds
            ? new Date(Date.now() + tokens.expiresInSeconds * 1000).toISOString()
            : null,
          refreshTokenEncrypted: tokens.refreshToken
            ? await encrypt(this.encryptionSecret, tokens.refreshToken)
            : undefined,
          scope: tokens.scope ?? undefined,
          metadata: tokens.metadata ? JSON.stringify(tokens.metadata) : undefined,
        });
        account = (await this.db.getAccount(account.id)) ?? account;
      }

      const attempt = (job.attempt ?? 0) + 1;
      const startedAt = new Date().toISOString();
      await this.db.updateTarget(job.target.id, {
        status: 'publishing',
        lastAttemptAt: startedAt,
      });
      await this.db.incrementJobAttempt(job.id, attempt);
      await this.db.writeDeliveryAttempt({
        targetId: job.target.id,
        jobId: job.id,
        postId: job.post.id,
        platform: job.platform,
        attempt,
        status: 'started',
        startedAt,
      });

      const result = await adapter.publish({
        account,
        post: job.post,
        target: job.target,
        media,
      });

      if (result.status === 'success') {
        await this.db.updateTarget(job.target.id, {
          status: 'published',
          platformPostId: result.platformPostId ?? null,
          platformUrl: result.platformUrl ?? null,
          publishedAt: result.publishedAt ?? new Date().toISOString(),
          errorCode: null,
          errorMessage: null,
          uncertainAt: null,
        });
        await this.db.completeJob(job.id);
        await this.db.writePublishLog({
          postId: job.post.id,
          accountId: job.account.id,
          platform: job.platform,
          status: 'success',
          platformPostId: result.platformPostId ?? null,
          platformUrl: result.platformUrl ?? null,
          attempt,
        });
        await this.db.writeDeliveryAttempt({
          targetId: job.target.id,
          jobId: job.id,
          postId: job.post.id,
          platform: job.platform,
          attempt,
          status: 'success',
          startedAt,
          finishedAt: new Date().toISOString(),
        });
        await this.db.writeAuditLog({
          userId: job.post.userId,
          action: 'publish.success',
          targetType: 'publish_job',
          targetId: job.id,
          metadata: { platform: job.platform, platformPostId: result.platformPostId },
        });
        await this.maybeFinalizePost(job.post.id);
        return { processed: true, skipped: false };
      }
      throw new AdapterError(job.platform, result.errorCode ?? 'PUBLISH_FAILED', result.errorMessage ?? 'Unknown error');
    } catch (err) {
      return this.handleJobFailure(job, err);
    }
  }

  /**
   * Exponential backoff + retry or DLQ.
   *
   * If the request failed without an HTTP response (timeout / socket reset),
   * the platform may already have accepted the post. Retrying blindly could
   * create a duplicate public post, so the delivery is marked `uncertain` and
   * never retried automatically.
   */
  private async handleJobFailure(job: DueJobWithContext, err: unknown): Promise<{ processed: boolean; skipped: boolean }> {
    const attempt = (job.attempt ?? 0) + 1;
    const errorMessage = err instanceof Error ? err.message : String(err);
    const errorCode = err instanceof AdapterError ? err.code : 'UNKNOWN';
    const uncertain = isUncertainFailure(err);
    const retryable = !uncertain && (err instanceof RateLimitError || (err instanceof AdapterError ? err.retryable : true));
    const retryAfterSeconds = err instanceof RateLimitError ? err.retryAfterSeconds : undefined;
    const now = new Date().toISOString();

    await this.db.updateTarget(job.target.id, {
      status: 'failed',
      errorCode,
      errorMessage: errorMessage.slice(0, 500),
      lastAttemptAt: now,
      retryCount: attempt,
      ...(uncertain ? { uncertainAt: now } : {}),
    });
    await this.db.incrementJobAttempt(job.id, attempt);
    await this.db.writePublishLog({
      postId: job.post.id,
      accountId: job.account.id,
      platform: job.platform,
      status: 'failed',
      errorCode: uncertain ? 'UNCERTAIN' : errorCode,
      errorMessage: errorMessage.slice(0, 500),
      attempt,
    });
    await this.db.writeDeliveryAttempt({
      targetId: job.target.id,
      jobId: job.id,
      postId: job.post.id,
      platform: job.platform,
      attempt,
      status: uncertain ? 'uncertain' : 'failed',
      errorCode: uncertain ? 'UNCERTAIN' : errorCode,
      errorMessage: errorMessage.slice(0, 500),
      startedAt: now,
      finishedAt: now,
    });
    await this.db.writeAuditLog({
      userId: job.post.userId,
      action: uncertain ? 'publish.uncertain' : 'publish.failed',
      targetType: 'publish_job',
      targetId: job.id,
      metadata: { platform: job.platform, attempt, error: errorMessage.slice(0, 300), uncertain },
    });

    if (uncertain || attempt >= MAX_ATTEMPTS || !retryable) {
      await this.db.moveJobToDLQ(job.id);
      await this.db.updateTarget(job.target.id, { status: 'failed' });
      await this.maybeFinalizePost(job.post.id);
      return { processed: true, skipped: false };
    }

    const delayMs = this.backoffMs(attempt, retryAfterSeconds);
    const nextRunAt = new Date(Date.now() + delayMs).toISOString();
    await this.db.failJob(job.id, errorMessage, nextRunAt);
    await this.db.updateTarget(job.target.id, { status: 'scheduled' });
    return { processed: true, skipped: false };
  }

  private backoffMs(attempt: number, retryAfterSeconds?: number): number {
    if (retryAfterSeconds && retryAfterSeconds > 0) return retryAfterSeconds * 1000;
    return Math.min(BASE_DELAY_MS * Math.pow(2, attempt - 1), 60 * 60 * 1000);
  }

  /** Finalize post status once all targets reach a terminal state. */
  private async maybeFinalizePost(postId: string): Promise<void> {
    const post = await this.db.getPost(postId);
    if (!post) return;
    const targets = await this.db.listTargetsByPost(postId);
    if (targets.length === 0) return;
    const allDone = targets.every((t) => ['published', 'failed', 'cancelled'].includes(t.status));
    if (!allDone) return;
    const allPublished = targets.every((t) => t.status === 'published');
    const anyFailed = targets.some((t) => t.status === 'failed');
    await this.db.updatePost(postId, {
      status: allPublished ? 'published' : anyFailed ? 'failed' : 'cancelled',
      ...(allPublished ? { publishedAt: new Date().toISOString() } : {}),
    });
  }
}
