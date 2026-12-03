/**
 * /api/v1/posts — unified posts, delivery tracking, retry and publishing.
 */

import type { Env, PostStatus } from '../../types';
import { Router, json } from './router';
import { ApiError, withAuthAndRateLimit } from '../middleware';
import { PostService } from '../../services/posts';
import { Scheduler } from '../../services/scheduler';
import { Database } from '../../db';
import { AdapterRegistry } from '../../adapters/registry';
import { normalisePostPatch, normalisePostPayload } from '../../services/publishing';

export function postsRoutes(env: Env) {
  const r = new Router();

  const scheduler = (db: Database) => new Scheduler(db, new AdapterRegistry(env), env.ENCRYPTION_KEY);
  const service = (db: Database) => new PostService(db, scheduler(db), env.PUBLISH_QUEUE);

  r.get('/', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const url = new URL(_innerReq.url);
      const status = url.searchParams.get('status') as PostStatus | undefined;
      const limit = Math.min(parseInt(url.searchParams.get('limit') || '50', 10) || 50, 100);
      const offset = Math.max(parseInt(url.searchParams.get('offset') || '0', 10) || 0, 0);
      const posts = await service(c.db).listPosts(c.userId, { status, limit, offset });
      return json({ posts });
    });
  });

  r.get('/deliveries/recent', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const url = new URL(_innerReq.url);
      const limit = Math.min(parseInt(url.searchParams.get('limit') || '50', 10) || 50, 100);
      const deliveries = await service(c.db).listRecentDeliveries(c.userId, limit);
      return json({ deliveries });
    });
  });

  r.post('/', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const payload = await readJson(_innerReq);
      const headerKey = _innerReq.headers.get('Idempotency-Key');
      if (headerKey && !payload.idempotencyKey) payload.idempotencyKey = headerKey;
      const input = await normalisePostPayload(c.db, c.userId, payload);
      const result = await service(c.db).createPost(input);
      return json(
        {
          post: result.post,
          targets: result.targets,
          jobIds: result.jobIds,
          idempotentReplay: result.idempotentReplay,
        },
        result.idempotentReplay ? 200 : 201,
      );
    });
  });

  r.get('/:id', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const post = await service(c.db).getPost(ctx.params.id);
      if (!post || post.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Post not found.');
      return json({ post });
    });
  });

  r.patch('/:id', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const body = await readJson(_innerReq);
      const svc = service(c.db);
      const post = await svc.getPost(ctx.params.id);
      if (!post || post.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Post not found.');
      if (post.status === 'publishing' || post.status === 'published') {
        throw new ApiError(409, 'POST_LOCKED', 'Publishing and published posts cannot be edited.');
      }
      const targets = await c.db.listTargetsByPost(post.id);
      const updates = await normalisePostPatch({
        db: c.db,
        userId: c.userId,
        post,
        targets,
        payload: body,
      });
      await svc.updatePost(ctx.params.id, updates);
      return json({ ok: true });
    });
  });

  r.delete('/:id', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const svc = service(c.db);
      const post = await svc.getPost(ctx.params.id);
      if (!post || post.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Post not found.');
      if (post.status === 'publishing' || post.status === 'published') {
        throw new ApiError(409, 'POST_LOCKED', 'Publishing and published posts cannot be deleted.');
      }
      await svc.deletePost(ctx.params.id);
      return json({ ok: true });
    });
  });

  r.post('/:id/publish', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const svc = service(c.db);
      const post = await svc.getPost(ctx.params.id);
      if (!post || post.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Post not found.');
      if (post.status === 'cancelled') throw new ApiError(409, 'POST_CANCELLED', 'Cancelled posts cannot be published.');
      const targets = await c.db.listTargetsByPost(post.id);
      if (targets.length === 0) {
        throw new ApiError(400, 'MISSING_TARGETS', 'Attach at least one platform account before publishing.');
      }
      const result = await svc.publishNow(ctx.params.id, c.userId);
      if (result.blocked) {
        throw new ApiError(
          409,
          'NO_RUNNABLE_DELIVERIES',
          'No delivery can run automatically. Resolve uncertain deliveries explicitly with confirmUncertain=true.',
        );
      }
      return json({ ok: true, ...result });
    });
  });

  r.post('/:id/schedule', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const body = await readJson(_innerReq);
      if (!body.scheduledAt || Number.isNaN(Date.parse(body.scheduledAt))) {
        throw new ApiError(400, 'MISSING_SCHEDULED_AT', 'scheduledAt must be an ISO-8601 timestamp.');
      }
      if (Date.parse(body.scheduledAt) <= Date.now()) {
        throw new ApiError(400, 'INVALID_SCHEDULED_AT', 'scheduledAt must be in the future.');
      }
      const svc = service(c.db);
      const post = await svc.getPost(ctx.params.id);
      if (!post || post.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Post not found.');
      if (post.status === 'published' || post.status === 'publishing' || post.status === 'cancelled') {
        throw new ApiError(409, 'POST_LOCKED', 'This post can no longer be scheduled.');
      }
      const targets = await c.db.listTargetsByPost(post.id);
      if (targets.length === 0) {
        throw new ApiError(400, 'MISSING_TARGETS', 'Attach at least one platform account before scheduling.');
      }
      await svc.updatePost(ctx.params.id, { status: 'scheduled', scheduledAt: body.scheduledAt });
      const jobIds = await scheduler(c.db).createJobsForPost(ctx.params.id);
      return json({ ok: true, jobIds });
    });
  });

  r.post('/:id/deliveries/:targetId/reconcile', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const body = await readJson(_innerReq);
      const svc = service(c.db);
      const post = await svc.getPost(ctx.params.id);
      if (!post || post.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Post not found.');
      const target = await c.db.getTarget(ctx.params.targetId);
      if (!target || target.postId !== post.id) throw new ApiError(404, 'NOT_FOUND', 'Delivery not found.');
      if (target.status === 'publishing') {
        throw new ApiError(409, 'ACTIVE_DELIVERY', 'A publish attempt is currently in progress.');
      }
      if (target.uncertainAt && body.confirmUncertain !== true) {
        throw new ApiError(
          409,
          'UNCERTAIN_DELIVERY',
          'Confirm the platform post ID only after checking the platform. Send confirmUncertain=true to reconcile.',
        );
      }
      if (typeof body.platformPostId !== 'string' || !body.platformPostId.trim() || body.platformPostId.length > 200) {
        throw new ApiError(400, 'INVALID_PLATFORM_POST_ID', 'platformPostId must be a non-empty string of 200 characters or fewer.');
      }
      let platformUrl: string | null = null;
      if (body.platformUrl !== undefined && body.platformUrl !== null) {
        if (typeof body.platformUrl !== 'string') {
          throw new ApiError(400, 'INVALID_PLATFORM_URL', 'platformUrl must be an http or https URL.');
        }
        try {
          const url = new URL(body.platformUrl);
          if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('bad protocol');
          platformUrl = url.toString();
        } catch {
          throw new ApiError(400, 'INVALID_PLATFORM_URL', 'platformUrl must be an http or https URL.');
        }
      }
      const reconciled = await svc.reconcileDelivery(post.id, c.userId, target.id, {
        platformPostId: body.platformPostId,
        platformUrl,
      });
      return json({ ok: true, target: reconciled });
    });
  });

  r.post('/:id/cancel', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const svc = service(c.db);
      const post = await svc.getPost(ctx.params.id);
      if (!post || post.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Post not found.');
      if (post.status === 'published') throw new ApiError(409, 'POST_PUBLISHED', 'Published posts cannot be cancelled.');
      const cancelled = await svc.cancelPost(ctx.params.id, c.userId);
      if (!cancelled) {
        throw new ApiError(
          409,
          'ACTIVE_DELIVERY',
          'A publish attempt is currently in progress. Wait for it to finish before cancelling.',
        );
      }
      return json({ ok: true });
    });
  });

  r.get('/:id/deliveries', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const result = await service(c.db).getDeliveries(ctx.params.id, c.userId);
      if (!result) throw new ApiError(404, 'NOT_FOUND', 'Post not found.');
      return json(result);
    });
  });

  r.post('/:id/deliveries/:targetId/retry', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const body = await readJson(_innerReq).catch(() => ({} as Record<string, unknown>));
      const svc = service(c.db);
      const post = await svc.getPost(ctx.params.id);
      if (!post || post.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Post not found.');
      const target = await c.db.getTarget(ctx.params.targetId);
      if (!target || target.postId !== post.id) throw new ApiError(404, 'NOT_FOUND', 'Delivery not found.');
      if (post.status === 'cancelled') {
        throw new ApiError(409, 'POST_CANCELLED', 'Cancelled posts cannot be retried.');
      }
      if (target.status === 'publishing') {
        throw new ApiError(409, 'ACTIVE_DELIVERY', 'A publish attempt is currently in progress. Wait for it to finish before retrying.');
      }
      if (target.platformPostId || target.status === 'published') {
        throw new ApiError(409, 'ALREADY_PUBLISHED', 'This delivery already published successfully and cannot be retried.');
      }
      if (target.uncertainAt && body.confirmUncertain !== true) {
        throw new ApiError(
          409,
          'UNCERTAIN_DELIVERY',
          'The platform may already have accepted this post. Retrying can create a duplicate. Send confirmUncertain=true to retry explicitly.',
        );
      }
      const key = `${post.id}:target:${target.id}`;
      const existing = await c.db.getJobByIdempotencyKey(key);
      if (existing?.status === 'processing') {
        throw new ApiError(409, 'ACTIVE_DELIVERY', 'A publish attempt is currently in progress. Wait for it to finish before retrying.');
      }
      const wasUncertain = Boolean(target.uncertainAt);
      await c.db.updateTarget(target.id, {
        status: 'scheduled',
        uncertainAt: null,
        errorCode: null,
        errorMessage: null,
        retryCount: 0,
      });
      await c.db.updatePost(post.id, { status: 'publishing', publishedAt: null });
      let jobId: string;
      if (existing) {
        await c.db.closeOpenDeliveryAttempts(
          existing.id,
          wasUncertain ? 'uncertain' : 'failed',
          wasUncertain ? 'UNCERTAIN' : 'RETRY',
          wasUncertain ? 'Operator confirmed a retry of an uncertain delivery.' : 'Delivery retry requested.',
        );
        await c.db.resetJobForRetry(existing.id, new Date().toISOString());
        jobId = existing.id;
      } else {
        jobId = await c.db.createJob({
          postId: post.id,
          accountId: target.accountId,
          platform: target.platform,
          status: 'pending',
          attempt: 0,
          maxAttempts: target.maxRetries,
          nextRunAt: new Date().toISOString(),
          idempotencyKey: key,
        });
      }
      try {
        await env.PUBLISH_QUEUE.send({ jobId, postId: post.id });
      } catch {
        // cron fallback
      }
      return json({ ok: true, jobId });
    });
  });

  return r;
}

async function readJson(req: Request): Promise<Record<string, any>> {
  const ct = req.headers.get('content-type') || '';
  if (!ct.includes('application/json')) throw new ApiError(415, 'INVALID_CONTENT_TYPE', 'Content-Type must be application/json.');
  try {
    const body = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new ApiError(400, 'INVALID_BODY', 'Request body must be a JSON object.');
    }
    return body as Record<string, any>;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(400, 'INVALID_JSON', 'Request body is not valid JSON.');
  }
}
