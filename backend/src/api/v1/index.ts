/**
 * /api/v1 router. Mounts all versioned endpoint groups.
 */

import type { Env } from '../../types';
import { Router } from './router';
import { accountsRoutes } from './accounts';
import { authRoutes } from './auth';
import { postsRoutes } from './posts';
import { aiRoutes } from './ai';
import { calendarRoutes } from './calendar';
import { queueRoutes } from './queue';
import { analyticsRoutes } from './analytics';
import { healthRoutes } from './health';

export function createV1Router(env: Env) {
  const r = new Router();
  r.use('/accounts', accountsRoutes(env));
  r.use('/auth', authRoutes(env));
  r.use('/posts', postsRoutes(env));
  r.use('/ai', aiRoutes(env));
  r.use('/calendar', calendarRoutes(env));
  r.use('/queue', queueRoutes(env));
  r.use('/analytics', analyticsRoutes(env));
  r.use('/health', healthRoutes());
  return r;
}
