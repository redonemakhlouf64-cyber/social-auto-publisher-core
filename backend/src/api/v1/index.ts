/**
 * /api/v1 router. Mounts all versioned endpoint groups.
 */

import { Router } from './router';
import { accountsRoutes } from './accounts';
import { authRoutes } from './auth';
import { postsRoutes } from './posts';
import { aiRoutes } from './ai';
import { calendarRoutes } from './calendar';
import { queueRoutes } from './queue';
import { analyticsRoutes } from './analytics';
import { healthRoutes } from './health';

export function createV1Router() {
  const r = new Router();
  r.use('/accounts', accountsRoutes);
  r.use('/auth', authRoutes);
  r.use('/posts', postsRoutes);
  r.use('/ai', aiRoutes);
  r.use('/calendar', calendarRoutes);
  r.use('/queue', queueRoutes);
  r.use('/analytics', analyticsRoutes);
  r.use('/health', healthRoutes);
  return r;
}
