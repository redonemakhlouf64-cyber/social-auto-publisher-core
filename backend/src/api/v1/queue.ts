/**
 * /api/v1/queue — publishing queue status and safe manual retry.
 */

import type { Env } from '../../types';
import { Router, json } from './router';
import { ApiError, withAuthAndRateLimit } from '../middleware';

export function queueRoutes(env: Env) {
  const r = new Router();

  r.get('/', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const rows = await c.db.queryAll<{ status: string; cnt: number }>(
        `SELECT j.status, COUNT(*) as cnt
         FROM publish_jobs j JOIN posts p ON p.id = j.post_id
         WHERE p.user_id = ?1 GROUP BY j.status`,
        [c.userId],
      );
      const recent = await c.db.queryAll<Record<string, unknown>>(
        `SELECT j.id, j.post_id, j.platform, j.status, j.attempt, j.max_attempts,
                j.next_run_at, j.last_error, j.updated_at,
                t.uncertain_at, t.platform_url
         FROM publish_jobs j
         JOIN posts p ON p.id = j.post_id
         LEFT JOIN post_platform_targets t
           ON t.post_id = j.post_id AND t.account_id = j.account_id AND t.platform = j.platform
         WHERE p.user_id = ?1
         ORDER BY j.updated_at DESC LIMIT 50`,
        [c.userId],
      );
      return json({ queue: rows, recent });
    });
  });

  r.get('/dlq', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const rows = await c.db.queryAll<Record<string, unknown>>(
        `SELECT j.id, j.post_id, j.account_id, j.platform, j.status, j.attempt,
                j.max_attempts, j.next_run_at, j.last_error, j.updated_at,
                t.id AS target_id, t.uncertain_at, t.platform_post_id, t.error_code,
                t.error_message
         FROM publish_jobs j
         JOIN posts p ON p.id = j.post_id
         LEFT JOIN post_platform_targets t
           ON t.post_id = j.post_id AND t.account_id = j.account_id AND t.platform = j.platform
         WHERE p.user_id = ?1 AND j.status = 'dlq'
         ORDER BY j.updated_at DESC LIMIT 100`,
        [c.userId],
      );
      return json({ deadLetter: rows });
    });
  });

  r.post('/retry/:id', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const jobId = ctx.params.id;
      const job = await c.db.getJob(jobId);
      if (!job) throw new ApiError(404, 'NOT_FOUND', 'Job not found.');
      const post = await c.db.getPost(job.postId);
      if (!post || post.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Job not found.');
      if (job.status !== 'failed' && job.status !== 'dlq') {
        throw new ApiError(400, 'BAD_STATUS', 'Only failed or DLQ jobs can be retried.');
      }
      const targets = await c.db.listTargetsByPost(job.postId);
      const target = targets.find((t) => t.accountId === job.accountId && t.platform === job.platform);
      if (!target) throw new ApiError(404, 'NOT_FOUND', 'Delivery not found.');
      if (post.status === 'cancelled') {
        throw new ApiError(409, 'POST_CANCELLED', 'Cancelled posts cannot be retried.');
      }
      if (target.status === 'publishing') {
        throw new ApiError(409, 'ACTIVE_DELIVERY', 'A publish attempt is currently in progress. Wait for it to finish before retrying.');
      }
      if (target.platformPostId || target.status === 'published') {
        throw new ApiError(409, 'ALREADY_PUBLISHED', 'This delivery already published successfully and cannot be retried.');
      }
      if (target.uncertainAt) {
        const body = (await _innerReq.json().catch(() => ({}))) as Record<string, unknown>;
        if (body.confirmUncertain !== true) {
          throw new ApiError(
            409,
            'UNCERTAIN_DELIVERY',
            'The platform may already have accepted this post. Retrying can create a duplicate. Send confirmUncertain=true to retry explicitly.',
          );
        }
      }
      const nextRunAt = new Date().toISOString();
      await c.db.closeOpenDeliveryAttempts(
        job.id,
        target.uncertainAt ? 'uncertain' : 'failed',
        target.uncertainAt ? 'UNCERTAIN' : 'RETRY',
        target.uncertainAt
          ? 'Operator confirmed a retry of an uncertain delivery.'
          : 'Queue retry requested.',
      );
      await c.db.resetJobForRetry(job.id, nextRunAt);
      await c.db.updateTarget(target.id, {
        status: 'scheduled',
        uncertainAt: null,
        errorCode: null,
        errorMessage: null,
        retryCount: 0,
      });
      await c.db.updatePost(post.id, { status: 'publishing', publishedAt: null });
      await c.db.writeAuditLog({
        userId: c.userId,
        action: 'queue.retry',
        targetType: 'publish_job',
        targetId: jobId,
        metadata: { platform: job.platform, uncertainOverride: Boolean(target.uncertainAt) },
      });
      try {
        await env.PUBLISH_QUEUE.send({ jobId: job.id, postId: post.id });
      } catch {
        // cron fallback
      }
      return json({ ok: true });
    });
  });

  return r;
}
