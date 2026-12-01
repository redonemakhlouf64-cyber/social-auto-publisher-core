/**
 * /api/v1/calendar — publishing calendar (aggregates scheduled posts).
 */

import type { Env } from '../../types';
import { Router } from './router';
import { json } from './router';
import { withAuthAndRateLimit } from '../middleware';

export function calendarRoutes(env: Env) {
  const r = new Router();

  r.get('/', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const url = new URL(_innerReq.url);
      const from = url.searchParams.get('from') ?? new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
      const to = url.searchParams.get('to') ?? new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
      // Aggregate scheduled posts across platforms.
      const rows = await c.db.queryAll<{ id: string; body: string; scheduled_at: string | null; status: string }>(
        `SELECT id, body, scheduled_at, status FROM posts
         WHERE user_id = ?1 AND scheduled_at BETWEEN ?2 AND ?3
         ORDER BY scheduled_at ASC`,
        [c.userId, from, to],
      );
      return json({ calendar: rows });
    });
  });

  return r;
}
