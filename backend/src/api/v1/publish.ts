/**
 * /api/v1/publish — one-shot unified publishing and job inspection.
 *
 * POST /publish accepts either { postId } to publish an existing post or the
 * same payload as POST /posts. A scheduledAt (or status=scheduled) schedules
 * instead of publishing now.
 */

import type { Env } from '../../types';
import { Router, json } from './router';
import { ApiError, withAuthAndRateLimit } from '../middleware';
import { PostService } from '../../services/posts';
import { Scheduler } from '../../services/scheduler';
import { Database } from '../../db';
import { AdapterRegistry } from '../../adapters/registry';
import { normalisePostPayload } from '../../services/publishing';

export function publishRoutes(env: Env) {
  const r = new Router();
  const service = (db: Database) => new PostService(db, new Scheduler(db, new AdapterRegistry(env), env.ENCRYPTION_KEY), env.PUBLISH_QUEUE);

  r.post('/', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const payload = await readJson(_innerReq);
      const svc = service(c.db);
      if (typeof payload.postId === 'string' && payload.postId) {
        const post = await svc.getPost(payload.postId);
        if (!post || post.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Post not found.');
        if (post.status === 'cancelled') throw new ApiError(409, 'POST_CANCELLED', 'Cancelled posts cannot be published.');
        const existingTargets = await c.db.listTargetsByPost(post.id);
        if (existingTargets.length === 0) {
          throw new ApiError(400, 'MISSING_TARGETS', 'Attach at least one platform account before publishing.');
        }
        const result = await svc.publishNow(payload.postId, c.userId);
        if (result.blocked) {
          throw new ApiError(
            409,
            'NO_RUNNABLE_DELIVERIES',
            'No delivery can run automatically. Resolve uncertain deliveries explicitly with confirmUncertain=true.',
          );
        }
        return json({ ok: true, postId: payload.postId, ...result });
      }

      const headerKey = _innerReq.headers.get('Idempotency-Key');
      if (headerKey && !payload.idempotencyKey) payload.idempotencyKey = headerKey;
      const input = await normalisePostPayload(c.db, c.userId, payload);
      if (input.targets.length === 0) {
        throw new ApiError(400, 'MISSING_TARGETS', 'Attach at least one platform account before publishing.');
      }
      const created = await svc.createPost(input);
      if (created.post.status === 'scheduled' || payload.publishNow === false) {
        return json(
          { ok: true, post: created.post, targets: created.targets, jobIds: created.jobIds, scheduled: created.post.status === 'scheduled' },
          created.idempotentReplay ? 200 : 201,
        );
      }
      const published = await svc.publishNow(created.post.id, c.userId);
      if (published.blocked) {
        throw new ApiError(
          409,
          'NO_RUNNABLE_DELIVERIES',
          'No delivery can run automatically. Resolve uncertain deliveries explicitly with confirmUncertain=true.',
        );
      }
      return json(
        {
          ok: true,
          post: created.post,
          targets: created.targets,
          jobIds: published.jobIds,
          idempotentReplay: created.idempotentReplay,
        },
        created.idempotentReplay ? 200 : 201,
      );
    });
  });

  r.get('/:jobId', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const job = await c.db.getJob(ctx.params.jobId);
      if (!job) throw new ApiError(404, 'NOT_FOUND', 'Publish job not found.');
      const post = await c.db.getPost(job.postId);
      if (!post || post.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Publish job not found.');
      const deliveries = await service(c.db).getDeliveries(post.id, c.userId);
      const delivery = deliveries?.deliveries.find(
        (d) => d.target.accountId === job.accountId && d.target.platform === job.platform,
      ) ?? null;
      return json({ job, post, delivery });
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
