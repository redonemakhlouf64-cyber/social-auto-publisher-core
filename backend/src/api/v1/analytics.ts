/**
 * /api/v1/analytics — publishing history and platform performance.
 * Only returns metrics actually tracked by the platform (publish logs).
 */

import type { Env } from '../../types';
import { Router } from './router';
import { json } from './router';
import { withAuthAndRateLimit } from '../middleware';

export function analyticsRoutes(env: Env) {
  const r = new Router();

  r.get('/', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const url = new URL(_innerReq.url);
      const from = url.searchParams.get('from') ?? new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
      const to = url.searchParams.get('to') ?? new Date().toISOString();

      const totals = await c.db.queryAll<{ status: string; cnt: number }>(
        `SELECT status, COUNT(*) as cnt FROM publish_logs
         WHERE created_at BETWEEN ?1 AND ?2 GROUP BY status`,
        [from, to],
      );

      const byPlatform = await c.db.queryAll<{ platform: string; status: string; cnt: number }>(
        `SELECT platform, status, COUNT(*) as cnt FROM publish_logs
         WHERE created_at BETWEEN ?1 AND ?2 GROUP BY platform, status`,
        [from, to],
      );

      const recent = await c.db.queryAll<{ platform: string; status: string; platform_post_id: string | null; created_at: string }>(
        `SELECT platform, status, platform_post_id, created_at FROM publish_logs
         WHERE created_at BETWEEN ?1 AND ?2
         ORDER BY created_at DESC LIMIT 100`,
        [from, to],
      );

      return json({ from, to, totals, byPlatform, recent });
    });
  });

  return r;
}
