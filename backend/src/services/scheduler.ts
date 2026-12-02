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
import type {
  PublishJob,
  PostPlatformTarget,
  SocialAccount,
  Post,
  MediaForPublish,
  PublishResult,
  DeliveryAttempt,
} from '../types';
import { AdapterRegistry } from '../adapters/registry';
import { RateLimitError, AdapterError, UncertainPublishError } from '../adapters/base';
import { encrypt } from '../crypto';
import { sanitizeErrorCode, sanitizeErrorText } from '../security/redact';

const BASE_DELAY_MS = 60_000; // 1 minute
const MAX_ATTEMPTS = 5;

function isUncertainFailure(err: unknown): boolean {
  if (err instanceof UncertainPublishError) return true;
  if (err instanceof RateLimitError) return false;
  // A 5xx response to a write request is not proof that the platform rejected
  // it. Treat it as uncertain rather than risking a duplicate publish.
  if (err instanceof AdapterError && err.statusCode !== undefined) return err.statusCode >= 500;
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
  async createJobsForPost(
    postId: string,
    options: { recoverTerminal?: boolean } = {},
  ): Promise<string[]> {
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
          // A retry is starting a new attempt; close any leftover started row
          // from the previous attempt so recovery cannot mistake it for a new
          // in-flight platform call.
          await this.db.closeOpenDeliveryAttempts(
            existing.id,
            'failed',
            'JOB_REQUEUED',
            'Previous attempt was requeued.',
          );
          await this.db.rescheduleJob(existing.id, nextRunAt);
          ids.push(existing.id);
        } else if (existing.status === 'dlq' && options.recoverTerminal) {
          // Explicit operator recovery: preserve the job identity and key, but
          // clear the terminal state. An open started attempt means the prior
          // process may have reached the platform; do not silently requeue it.
          const open = await this.findOpenStartedAttempt(postId, existing.id);
          if (open) {
            await this.db.updateTarget(t.id, {
              status: 'failed',
              uncertainAt: new Date().toISOString(),
              errorCode: 'UNCERTAIN',
              errorMessage: 'Recovered an interrupted publish attempt; confirm before retrying.',
            });
            await this.db.closeOpenDeliveryAttempts(
              existing.id,
              'uncertain',
              'UNCERTAIN',
              'Open attempt recovered after a worker interruption.',
            );
            continue;
          }
          await this.db.closeOpenDeliveryAttempts(
            existing.id,
            'failed',
            'JOB_REQUEUED',
            'Dead-letter job explicitly requeued by the operator.',
          );
          await this.db.resetJobForRetry(existing.id, nextRunAt);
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
    if (ids.length === 0 && targets.some((t) => t.uncertainAt || t.status === 'failed')) {
      await this.maybeFinalizePost(postId);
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
      await this.db.closeOpenDeliveryAttempts(job.id, 'success');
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
      await this.db.updateTarget(job.target.id, { status: 'cancelled' });
      await this.db.moveJobToDLQ(job.id);
      return { processed: false, skipped: true };
    }

    // Acquire lock; if another worker holds a fresh lock, skip.
    const locked = await this.db.lockJob(job.id, workerId);
    if (!locked) return { processed: false, skipped: true };

    try {
      // Re-read after claiming. Cancellation uses an atomic post update that
      // refuses while this fresh claim exists, so a cancelled post cannot be
      // published by a worker that raced the cancel request.
      const freshPost = await this.db.getPost(job.post.id);
      const freshTarget = await this.db.getTarget(job.target.id);
      if (!freshPost || !freshTarget || freshPost.status === 'cancelled' || freshTarget.status === 'cancelled') {
        await this.db.updateTarget(job.target.id, { status: 'cancelled' });
        await this.db.moveJobToDLQ(job.id);
        return { processed: false, skipped: true };
      }

      // A started delivery attempt without a persisted platform ID means the
      // previous worker may have reached the platform. Recover conservatively.
      const openAttempt = await this.findOpenStartedAttempt(job.post.id, job.id);
      if (openAttempt) return this.recoverOpenAttempt(job, openAttempt);

      const adapter = this.registry.get(job.platform);

      // Refresh expiring tokens before publishing (currently Pinterest).
      let account = freshTarget
        ? (await this.db.getAccount(job.account.id)) ?? job.account
        : job.account;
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

      let result: PublishResult;
      try {
        result = await adapter.publish({
          account,
          post: freshPost,
          target: freshTarget,
          media,
        });
      } catch (err) {
        // Once the platform call has been invoked, an unknown error is
        // potentially an accepted post. Only definitive HTTP failures are
        // safe to retry normally.
        return this.handleJobFailure(job, err, {
          attempt,
          platformInvoked: true,
        });
      }

      if (result.status !== 'success') {
        return this.handleJobFailure(
          job,
          new AdapterError(job.platform, result.errorCode ?? 'PUBLISH_FAILED', result.errorMessage ?? 'Unknown error'),
          { attempt },
        );
      }

      // The platform ID is the first durable write after a successful external
      // call. If this write fails, the target must become uncertain rather than
      // being automatically retried.
      try {
        await this.db.updateTarget(job.target.id, {
          status: 'published',
          platformPostId: result.platformPostId ?? null,
          platformUrl: result.platformUrl ?? null,
          publishedAt: result.publishedAt ?? new Date().toISOString(),
          errorCode: null,
          errorMessage: null,
          uncertainAt: null,
        });
      } catch {
        return this.handleJobFailure(
          job,
          new UncertainPublishError(
            job.platform,
            'PERSISTENCE_UNCERTAIN',
            'Platform publish succeeded but the local result could not be persisted. Operator reconciliation is required.',
          ),
          { attempt, forceUncertain: true },
        );
      }

      await this.finalizeSuccessfulPublish(job, result, attempt, startedAt);
      return { processed: true, skipped: false };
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
  private async handleJobFailure(
    job: DueJobWithContext,
    err: unknown,
    opts: { attempt?: number; platformInvoked?: boolean; forceUncertain?: boolean } = {},
  ): Promise<{ processed: boolean; skipped: boolean }> {
    const attempt = opts.attempt ?? (job.attempt ?? 0) + 1;
    const errorMessage = sanitizeErrorText(err instanceof Error ? err.message : String(err));
    const errorCode = sanitizeErrorCode(err instanceof AdapterError ? err.code : 'UNKNOWN');
    const uncertain = opts.forceUncertain || isUncertainFailure(err)
      || Boolean(opts.platformInvoked && !(err instanceof AdapterError));
    const retryable = !uncertain && (err instanceof RateLimitError || (err instanceof AdapterError ? err.retryable : true));
    const retryAfterSeconds = err instanceof RateLimitError ? err.retryAfterSeconds : undefined;
    const now = new Date().toISOString();

    await this.db.updateTarget(job.target.id, {
      status: 'failed',
      errorCode: uncertain ? 'UNCERTAIN' : errorCode,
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
    await this.db.closeOpenDeliveryAttempts(
      job.id,
      uncertain ? 'uncertain' : 'failed',
      uncertain ? 'UNCERTAIN' : errorCode,
      errorMessage,
    );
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

  /** Find the durable evidence that a platform call may have been sent. */
  private async findOpenStartedAttempt(postId: string, jobId: string): Promise<DeliveryAttempt | null> {
    const attempts = await this.db.listDeliveryAttempts(postId);
    return attempts
      .filter((a) => a.jobId === jobId && a.status === 'started')
      .sort((a, b) => a.attempt - b.attempt)[0] ?? null;
  }

  /**
   * A worker crashed or lost the local write after the platform call started.
   * The platform may have accepted the post, so the only safe automatic action
   * is to mark the delivery uncertain and require explicit operator confirmation
   * before another attempt.
   */
  private async recoverOpenAttempt(
    job: DueJobWithContext,
    open: DeliveryAttempt,
  ): Promise<{ processed: boolean; skipped: boolean }> {
    const now = new Date().toISOString();
    const message = 'Recovered an interrupted publish attempt; the platform may already have accepted this post.';
    await this.db.updateTarget(job.target.id, {
      status: 'failed',
      errorCode: 'UNCERTAIN',
      errorMessage: message,
      lastAttemptAt: now,
      uncertainAt: now,
    });
    await this.db.incrementJobAttempt(job.id, open.attempt);
    await this.db.closeOpenDeliveryAttempts(job.id, 'uncertain', 'UNCERTAIN', message);
    await this.db.moveJobToDLQ(job.id);
    await this.db.writeAuditLog({
      userId: job.post.userId,
      action: 'publish.uncertain.recovered',
      targetType: 'publish_job',
      targetId: job.id,
      metadata: { platform: job.platform, attempt: open.attempt, jobStatus: job.status },
    });
    await this.maybeFinalizePost(job.post.id);
    return { processed: true, skipped: false };
  }

  /**
   * Once the platform ID is durable, subsequent logging/audit failures must not
   * turn a known success into a retryable failure. A failed completeJob remains
   * recoverable because duplicate prevention sees platformPostId and completes
   * the claim on the next stale-lock recovery pass.
   */
  private async finalizeSuccessfulPublish(
    job: DueJobWithContext,
    result: PublishResult,
    attempt: number,
    startedAt: string,
  ): Promise<void> {
    try {
      await this.db.completeJob(job.id);
    } catch (err) {
      console.error('Failed to mark publish job completed; stale-lock recovery will retry', sanitizeErrorText(err));
    }
    try {
      await this.db.writePublishLog({
        postId: job.post.id,
        accountId: job.account.id,
        platform: job.platform,
        status: 'success',
        platformPostId: result.platformPostId ?? null,
        platformUrl: result.platformUrl ?? null,
        attempt,
      });
    } catch (err) {
      console.error('Failed to write publish success log', sanitizeErrorText(err));
    }
    try {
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
      await this.db.closeOpenDeliveryAttempts(job.id, 'success');
    } catch (err) {
      console.error('Failed to write delivery success history', sanitizeErrorText(err));
    }
    try {
      await this.db.writeAuditLog({
        userId: job.post.userId,
        action: 'publish.success',
        targetType: 'publish_job',
        targetId: job.id,
        metadata: { platform: job.platform, platformPostId: result.platformPostId },
      });
    } catch (err) {
      console.error('Failed to write publish success audit', sanitizeErrorText(err));
    }
    try {
      await this.maybeFinalizePost(job.post.id);
    } catch (err) {
      console.error('Failed to finalize post after publish success', sanitizeErrorText(err));
    }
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
