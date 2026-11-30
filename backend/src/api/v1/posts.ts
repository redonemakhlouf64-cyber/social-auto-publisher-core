/**
 * /api/v1/posts — posts CRUD and publishing.
 */

import { Router } from './router';
import { json } from './router';
import { withAuthAndRateLimit } from '../middleware';
import { PostService } from '../../services/posts';
import { Scheduler } from '../../services/scheduler';
import { Database } from '../../db';
import { AdapterRegistry } from '../../adapters/registry';

export function postsRoutes(env: { ENCRYPTION_KEY?: string; DEFAULT_TIMEZONE?: string; [key: string]: unknown }) {
  const encSecret = env.ENCRYPTION_KEY ?? '';
  const r = new Router();

  const makeScheduler = (db: Database) => new Scheduler(
    db,
    new AdapterRegistry(env as any),
    { DEFAULT_TIMEZONE: env.DEFAULT_TIMEZONE },
  );

  r.get('/', async (req, ctx) => {
    return withAuthAndRateLimit(env as any, req, async (_req, c) => {
      const url = new URL(_req.url);
      const status = url.searchParams.get('status') as any;
      const limit = parseInt(url.searchParams.get('limit') || '50', 10);
      const offset = parseInt(url.searchParams.get('offset') || '0', 10);
      const svc = new PostService(c.db, makeScheduler(c.db));
      const posts = await svc.listPosts(c.userId, { status, limit, offset });
      return json({ posts });
    });
  });

  r.post('/', async (req, ctx) => {
    return withAuthAndRateLimit(env as any, req, async (_req, c) => {
      const body = await parsePostBody(_req);
      const svc = new PostService(c.db, makeScheduler(c.db));
      const result = await svc.createPost({
        userId: c.userId,
        title: body.title ?? null,
        body: body.body,
        status: body.status,
        scheduledAt: body.scheduledAt ?? null,
        language: body.language ?? null,
        brandVoice: body.brandVoice ?? null,
        mediaIds: body.mediaIds ?? [],
        aiGenerated: body.aiGenerated ?? false,
        aiPrompt: body.aiPrompt ?? null,
        idempotencyKey: body.idempotencyKey,
        targets: body.targets,
      });
      return json({ post: result.post, targets: result.targets, jobIds: result.jobIds }, 201);
    });
  });

  r.get('/:id', async (req, ctx) => {
    return withAuthAndRateLimit(env as any, req, async (_req, c) => {
      const svc = new PostService(c.db, makeScheduler(c.db));
      const post = await svc.getPost(ctx.params.id);
      if (!post || post.userId !== c.userId) {
        return json({ error: { code: 'NOT_FOUND', message: 'Post not found.' } }, 404);
      }
      return json({ post });
    });
  });

  r.patch('/:id', async (req, ctx) => {
    return withAuthAndRateLimit(env as any, req, async (_req, c) => {
      const body = await parsePatchBody(_req);
      const svc = new PostService(c.db, makeScheduler(c.db));
      const post = await svc.getPost(ctx.params.id);
      if (!post || post.userId !== c.userId) {
        return json({ error: { code: 'NOT_FOUND', message: 'Post not found.' } }, 404);
      }
      await svc.updatePost(ctx.params.id, body);
      return json({ ok: true });
    });
  });

  r.delete('/:id', async (req, ctx) => {
    return withAuthAndRateLimit(env as any, req, async (_req, c) => {
      const svc = new PostService(c.db, makeScheduler(c.db));
      const post = await svc.getPost(ctx.params.id);
      if (!post || post.userId !== c.userId) {
        return json({ error: { code: 'NOT_FOUND', message: 'Post not found.' } }, 404);
      }
      await svc.deletePost(ctx.params.id);
      return json({ ok: true });
    });
  });

  r.post('/:id/publish', async (req, ctx) => {
    return withAuthAndRateLimit(env as any, req, async (_req, c) => {
      const svc = new PostService(c.db, makeScheduler(c.db));
      const result = await svc.publishNow(ctx.params.id, c.userId);
      return json({ ok: true, ...result });
    });
  });

  r.post('/:id/schedule', async (req, ctx) => {
    return withAuthAndRateLimit(env as any, req, async (_req, c) => {
      const body = await parseScheduleBody(_req);
      const svc = new PostService(c.db, makeScheduler(c.db));
      const post = await svc.getPost(ctx.params.id);
      if (!post || post.userId !== c.userId) {
        return json({ error: { code: 'NOT_FOUND', message: 'Post not found.' } }, 404);
      }
      await svc.updatePost(ctx.params.id, { status: 'scheduled', scheduledAt: body.scheduledAt });
      const scheduler = new Scheduler(c.db, new AdapterRegistry(env as any), { DEFAULT_TIMEZONE: env.DEFAULT_TIMEZONE });
      const jobIds = await scheduler.createJobsForPost(ctx.params.id);
      return json({ ok: true, jobIds });
    });
  });

  return r;
}

async function parsePostBody(req: Request): Promise<any> {
  const ct = req.headers.get('content-type') || '';
  if (!ct.includes('application/json')) throw new Error('INVALID_CONTENT_TYPE');
  const body = (await req.json()) as any;
  if (!body.body || typeof body.body !== 'string') throw new Error('MISSING_BODY');
  if (!body.targets || !Array.isArray(body.targets) || body.targets.length === 0) throw new Error('MISSING_TARGETS');
  if (!body.idempotencyKey) body.idempotencyKey = crypto.randomUUID();
  if (!body.status) body.status = 'draft';
  return body;
}

async function parsePatchBody(req: Request): Promise<any> {
  const body = (await req.json()) as any;
  const allowed = ['title', 'body', 'status', 'scheduledAt', 'language', 'brandVoice', 'mediaIds', 'aiPrompt'];
  const out: any = {};
  for (const k of allowed) if (body[k] !== undefined) out[k] = body[k];
  return out;
}

async function parseScheduleBody(req: Request): Promise<any> {
  const body = (await req.json()) as any;
  if (!body.scheduledAt) throw new Error('MISSING_SCHEDULED_AT');
  return body;
}
