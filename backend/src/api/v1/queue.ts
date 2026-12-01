/**
 * /api/v1/queue — publishing queue status.
 */

import type { Env } from '../../types';
import { Router } from './router';
import { json } from './router';
import { withAuthAndRateLimit } from '../middleware';

export function queueRoutes(env: Env) {
  const r = new Router();

  r.get('/', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      // Aggregate job statuses.
      const rows = await c.db.queryAll<{ status: string; cnt: number }>(
        `SELECT status, COUNT(*) as cnt FROM publish_jobs GROUP BY status`,
        [],
      );
      const recent = await c.db.queryAll<{ id: string; platform: string; status: string; next_run_at: string; last_error: string | null }>(
        `SELECT id, platform, status, next_run_at, last_error FROM publish_jobs
         ORDER BY updated_at DESC LIMIT 50`,
        [],
      );
      return json({ queue: rows, recent });
    });
  });

  r.post('/retry/:id', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const jobId = ctx.params.id;
      const job = await c.db.getJob(jobId);
      if (!job) return json({ error: { code: 'NOT_FOUND', message: 'Job not found.' } }, 404);
      if (job.status !== 'failed' && job.status !== 'dlq') {
        return json({ error: { code: 'BAD_STATUS', message: 'Only failed or DLQ jobs can be retried.' } }, 400);
      }
      const nextRunAt = new Date().toISOString();
      await c.db.query(
        `UPDATE publish_jobs SET status = 'pending', last_error = NULL, next_run_at = ?1, updated_at = datetime('now') WHERE id = ?2`,
        [nextRunAt, jobId],
      );
      await c.db.writeAuditLog({
        userId: c.userId,
        action: 'queue.retry',
        targetType: 'publish_job',
        targetId: jobId,
        metadata: { platform: job.platform },
      });
      return json({ ok: true });
    });
  });

  return r;
}
