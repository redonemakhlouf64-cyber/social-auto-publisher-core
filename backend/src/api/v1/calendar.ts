/**
 * /api/v1/calendar — publishing calendar (aggregates scheduled posts).
 */

import { Router } from './router';
import { json } from './router';
import { withAuthAndRateLimit } from '../middleware';

export function calendarRoutes(env: { [key: string]: unknown }) {
  const r = new Router();

  r.get('/', async (req, ctx) => {
    return withAuthAndRateLimit(env as any, req, async (_req, c) => {
      const db = new DatabaseWrapper(c.db);
      const url = new URL(_req.url);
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

class DatabaseWrapper {
  constructor(public db: any) {}
  queryAll(sql: string, params: unknown[] = []) {
    return this.db.queryAll(sql, params);
  }
}
