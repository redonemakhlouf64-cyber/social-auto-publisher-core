/**
 * /api/v1/media — authenticated R2 media upload/list/delete.
 *
 * Media must be uploaded here before it can be referenced by a post. The API
 * never fetches arbitrary remote URLs, which prevents SSRF.
 */

import type { Env } from '../../types';
import { Router, json } from './router';
import { ApiError, withAuthAndRateLimit } from '../middleware';
import { MediaService } from '../../services/media';

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export function mediaRoutes(env: Env) {
  const r = new Router();

  r.get('/', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const svc = new MediaService(c.db, env.MEDIA, c.userId, env.APP_URL || new URL(_innerReq.url).origin);
      return json({ media: await svc.listMedia() });
    });
  });

  r.post('/', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const ct = _innerReq.headers.get('content-type') || '';
      if (!ct.includes('multipart/form-data')) {
        throw new ApiError(415, 'INVALID_CONTENT_TYPE', 'Use multipart/form-data with a file field.');
      }
      let form: FormData;
      try {
        form = await _innerReq.formData();
      } catch {
        throw new ApiError(400, 'INVALID_MULTIPART', 'Could not parse the multipart upload.');
      }
      const entry = form.get('file') ?? form.get('media');
      if (!entry || typeof entry === 'string') throw new ApiError(400, 'MISSING_FILE', 'Attach an image in the file field.');
      const file = entry as File;
      if (file.size === 0) throw new ApiError(400, 'EMPTY_FILE', 'The uploaded file is empty.');
      if (file.size > MAX_UPLOAD_BYTES) throw new ApiError(413, 'FILE_TOO_LARGE', 'Images must be 10 MB or smaller.');
      const data = new Uint8Array(await file.arrayBuffer());
      const svc = new MediaService(c.db, env.MEDIA, c.userId, env.APP_URL || new URL(_innerReq.url).origin);
      try {
        const media = await svc.upload({ filename: file.name || 'upload.jpg', contentType: file.type, data });
        return json({ media }, 201);
      } catch (err) {
        throw new ApiError(400, 'INVALID_MEDIA', err instanceof Error ? err.message : 'Invalid media.');
      }
    });
  });

  r.get('/:id', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const media = await c.db.getMediaById(ctx.params.id);
      if (!media || media.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Media not found.');
      return json({ media });
    });
  });

  r.delete('/:id', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const media = await c.db.getMediaById(ctx.params.id);
      if (!media || media.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Media not found.');
      await env.MEDIA.delete(media.r2Key);
      await c.db.deleteMedia(media.id);
      return json({ ok: true });
    });
  });

  return r;
}
